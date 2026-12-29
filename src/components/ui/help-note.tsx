import { useEffect, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/** An info button that shows its note on click, so it works on touch too. Put it in a `relative` row. */
export function HelpNote({ label, className, children }: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function outside(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    }
    document.addEventListener("mousedown", outside);
    // Capture runs before the export dialog's own Escape handler, which would close the dialog.
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return (
    <span ref={root} className="contents">
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="-ml-1 shrink-0 text-muted-foreground hover:text-foreground">
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div role="note" className={cn("absolute left-0 top-full z-20 mt-1 w-60 space-y-1.5 rounded-md border bg-popover p-3 text-xs font-normal leading-snug text-popover-foreground shadow-md", className)}>
          {children}
        </div>
      )}
    </span>
  );
}
