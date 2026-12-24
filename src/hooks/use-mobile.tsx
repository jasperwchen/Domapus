import { useSyncExternalStore } from "react"

const MOBILE_BREAKPOINT = 768
const snapshot = () => typeof window !== "undefined" && window.innerWidth < MOBILE_BREAKPOINT

function subscribe(notify: () => void) {
  const query = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

export function useIsMobile() {
  // Read synchronously to avoid painting the desktop layout on a phone first.
  return useSyncExternalStore(subscribe, snapshot, () => false)
}
