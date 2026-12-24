import { useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode } from "react"
import type { Root } from "@radix-ui/react-toast"

type Toast = Omit<ComponentPropsWithoutRef<typeof Root>, "title"> & {
  title?: ReactNode
  description?: ReactNode
  action?: ReactNode
  variant?: "default" | "destructive" | null
}

let current: (Toast & { id: string }) | null = null
let count = 0
let removal: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(next: typeof current) {
  current = next
  listeners.forEach(listener => listener())
}

export function toast(props: Toast) {
  clearTimeout(removal)
  count = (count + 1) % Number.MAX_SAFE_INTEGER
  const id = String(count)
  publish({
    ...props,
    id,
    open: true,
    onOpenChange(open) {
      if (open || current?.id !== id || !current.open) return
      publish({ ...current, open: false })
      removal = setTimeout(() => {
        if (current?.id === id) publish(null)
      }, 1_000_000)
    },
  })
}

export function useToast() {
  return useSyncExternalStore(subscribe, () => current)
}
