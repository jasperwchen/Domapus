import { createContext } from "react";

export const ModalContainer = createContext<HTMLElement | null>(null);

let open: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** The open dialog. It covers the page and blocks clicks there, so toasts have to draw inside it. */
export const openModal = {
  get: () => open,
  set(element: HTMLElement | null) {
    open = element;
    listeners.forEach(listener => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
