import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ModalContainer, openModal } from "./modal-context";

export function Modal({ children, label, onClose, className, busy = false }: {
  children: ReactNode; label: string; onClose: () => void; className?: string; busy?: boolean;
}) {
  const [element, setElement] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (!element) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    openModal.set(element);
    return () => {
      openModal.set(null);
      element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [element]);
  return createPortal(
    <dialog ref={setElement} aria-label={label} aria-modal="true" className={className}
      style={{ margin: 0, width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none",
        padding: 0, border: 0 }}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <ModalContainer.Provider value={element}>{children}</ModalContainer.Provider>
    </dialog>, document.body,
  );
}
