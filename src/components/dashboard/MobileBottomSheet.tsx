import { useRef, useEffect, useLayoutEffect, useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLatest } from "@/hooks/use-latest";
import { useMapPresence } from "@/lib/map-presence";

interface MobileBottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Fires after the close animation finishes and the sheet unmounts. */
  onExited?: () => void;
  /** Drops the sheet to its peek height when this turns true, uncovering the map. */
  peek?: boolean;
  children: ReactNode;
}

const SNAP_CLOSED = 0;
/** Percent of the space under the top bar the sheet takes when it opens. */
export const SNAP_PEEK = 48;
const SNAP_FULL = 100;
const VELOCITY_THRESHOLD = 0.5;
const DRAG_THRESHOLD = 10;

function closestSnap(height: number, velocity: number) {
  if (velocity > VELOCITY_THRESHOLD) return height > SNAP_PEEK + 10 ? SNAP_PEEK : SNAP_CLOSED;
  if (velocity < -VELOCITY_THRESHOLD) return height < SNAP_PEEK - 10 ? SNAP_PEEK : SNAP_FULL;
  if (height <= SNAP_PEEK / 2) return SNAP_CLOSED;
  if (height <= (SNAP_PEEK + SNAP_FULL) / 2) return SNAP_PEEK;
  return SNAP_FULL;
}

export function MobileBottomSheet({ isOpen, onClose, onExited, peek = false, children }: MobileBottomSheetProps) {
  const dragRef = useRef<{
    startY: number;
    startHeight: number;
    currentHeight: number;
    last: { y: number; time: number };
    previous: { y: number; time: number };
    hasMoved: boolean;
  } | null>(null);
  const [sheetHeight, setSheetHeight] = useState(SNAP_CLOSED);
  const [isDragging, setIsDragging] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const mapVisible = useMapPresence().visible;
  const [maxSheetHeightPx, setMaxSheetHeightPx] = useState(0);
  const [bottomOffset, setBottomOffset] = useState(0);
  const sheetRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onExitedRef = useLatest(onExited);

  useEffect(() => {
    const updateLayout = () => {
      const header = document.querySelector<HTMLElement>('[data-top-bar]');
      const vv = window.visualViewport;
      const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      // Cover the search controls while leaving room for the keyboard and top bar.
      setBottomOffset(Math.max(0, window.innerHeight - bottom));
      setMaxSheetHeightPx(Math.max(0, bottom - (header?.getBoundingClientRect().bottom ?? 0)));
    };

    updateLayout();
    window.addEventListener('resize', updateLayout);
    window.visualViewport?.addEventListener('resize', updateLayout);
    window.visualViewport?.addEventListener('scroll', updateLayout);

    const header = document.querySelector<HTMLElement>('[data-top-bar]');
    const observer = new ResizeObserver(updateLayout);
    if (header) observer.observe(header);

    return () => {
      window.removeEventListener('resize', updateLayout);
      window.visualViewport?.removeEventListener('resize', updateLayout);
      window.visualViewport?.removeEventListener('scroll', updateLayout);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      setIsVisible(true);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setSheetHeight(SNAP_PEEK);
        });
      });
    } else {
      setSheetHeight(SNAP_CLOSED);
      const timer = setTimeout(() => {
        setIsVisible(false);
        onExitedRef.current?.();
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [isOpen, onExitedRef]);

  useEffect(() => {
    if (peek && isOpen) setSheetHeight(h => Math.min(h, SNAP_PEEK));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek]);

  const snapTo = useCallback((targetHeight: number) => {
    setSheetHeight(targetHeight);
    if (targetHeight === SNAP_CLOSED) onClose();
  }, [onClose]);

  const handlePointerStart = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const sample = { y: e.clientY, time: Date.now() };
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startY: e.clientY, startHeight: sheetHeight, currentHeight: sheetHeight,
      last: sample, previous: sample, hasMoved: false,
    };
    setIsDragging(true);
  }, [sheetHeight]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = drag.startY - e.clientY;
    const percent = maxSheetHeightPx > 0 ? delta / maxSheetHeightPx * 100 : 0;
    drag.hasMoved ||= Math.abs(delta) > DRAG_THRESHOLD;
    drag.previous = drag.last;
    drag.last = { y: e.clientY, time: Date.now() };
    drag.currentHeight = Math.max(0, Math.min(SNAP_FULL + 5, drag.startHeight + percent));
    setSheetHeight(drag.currentHeight);
  }, [maxSheetHeightPx]);

  const handlePointerEnd = useCallback((e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Pointer capture may already have been released.
    }
    const now = Date.now();
    // A pause or cancellation ends the flick; snap by position alone.
    const velocity = now - drag.last.time > 100 || e.type === "pointercancel"
      ? 0 : (e.clientY - drag.previous.y) / (now - drag.previous.time || 1);
    dragRef.current = null;
    setIsDragging(false);
    if (drag.hasMoved) snapTo(closestSnap(drag.currentHeight, velocity));
  }, [snapTo]);

  useEffect(() => {
    if (!isVisible) return;
    const viewport = window.visualViewport;
    const keyboardGap = viewport ? window.innerHeight - viewport.offsetTop - viewport.height : 0;
    if (keyboardGap > 50 && sheetHeight < SNAP_FULL) {
      setSheetHeight(SNAP_FULL);
    }
  }, [bottomOffset, isVisible, sheetHeight]);

  useLayoutEffect(() => {
    if (!isVisible) return;
    const sheet = sheetRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = opener;
    sheet?.focus({ preventScroll: true });
    return () => {
      if (sheet?.contains(document.activeElement) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [isVisible]);

  useLayoutEffect(() => {
    if (!isOpen && sheetRef.current?.contains(document.activeElement) && openerRef.current?.isConnected) {
      openerRef.current.focus({ preventScroll: true });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !mapVisible) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, mapVisible, onClose]);

  // Portaled to the body, so the hidden map's wrapper does not hide it.
  if (!isVisible || !mapVisible) return null;

  const sheetHeightPx = (sheetHeight / 100) * maxSheetHeightPx;

  return createPortal(
      <div
        ref={sheetRef}
        role="dialog"
        aria-label="ZIP details"
        tabIndex={-1}
        className="fixed left-0 right-0 z-[1002] bg-dashboard-panel rounded-t-[14px] flex flex-col shadow-[0_-10px_40px_rgba(0,0,0,0.15)]"
        style={{
          bottom: `${bottomOffset}px`,
          height: `${sheetHeightPx}px`,
          transition: isDragging ? 'none' : 'height 300ms cubic-bezier(0.32, 0.72, 0, 1), bottom 100ms ease',
          willChange: 'height, bottom',
          maxHeight: `${maxSheetHeightPx}px`,
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <div className="relative flex-shrink-0">
          <div
            className="absolute inset-x-0 -top-5 h-16 cursor-grab active:cursor-grabbing touch-none select-none z-10"
            onPointerDown={handlePointerStart}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          />
          <div className="py-2">
            <div className="mx-auto w-12 h-1 rounded-full bg-gray-300" />
          </div>
          <button className="relative z-20 mx-auto block min-h-10 px-4 text-xs underline"
            aria-expanded={sheetHeight > SNAP_PEEK}
            onClick={() => snapTo(sheetHeight > SNAP_PEEK ? SNAP_PEEK : SNAP_FULL)}>
            {sheetHeight > SNAP_PEEK ? "Collapse details" : "Expand details"}
          </button>
        </div>

        <div className="flex-1 overflow-hidden min-h-0">
          {children}
        </div>
      </div>, document.body,
  );
}
