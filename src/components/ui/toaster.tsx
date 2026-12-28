import { useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import * as Toast from "@radix-ui/react-toast"
import { X } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { openModal } from "./modal-context"

const rootClass = "group pointer-events-auto relative flex w-full items-center justify-between space-x-4 overflow-hidden rounded-md border p-6 pr-8 shadow-lg transition-all data-[swipe=cancel]:translate-x-0 data-[swipe=end]:translate-x-[var(--radix-toast-swipe-end-x)] data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=move]:transition-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[swipe=end]:animate-out data-[state=closed]:fade-out-80 data-[state=closed]:slide-out-to-right-full data-[state=open]:slide-in-from-top-full data-[state=open]:sm:slide-in-from-bottom-full"

export function Toaster() {
  const toast = useToast()
  const modal = useSyncExternalStore(openModal.subscribe, openModal.get)
  let content = null
  if (toast) {
    const { id, title, description, action, className, variant = "default", ...props } = toast
    const color = {
      default: "border bg-background text-foreground",
      destructive: "destructive group border-destructive bg-destructive text-destructive-foreground",
    }
    content = (
      <Toast.Root key={id} className={cn(rootClass, variant && color[variant], className)} {...props}>
        <div className="grid gap-1">
          {title && <Toast.Title className="text-sm font-semibold">{title}</Toast.Title>}
          {description && <Toast.Description className="text-sm opacity-90">{description}</Toast.Description>}
        </div>
        {action}
        <Toast.Close className="absolute right-2 top-2 rounded-md p-1 text-foreground/50 opacity-0 transition-opacity hover:text-foreground focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100 group-[.destructive]:text-red-300 group-[.destructive]:hover:text-red-50 group-[.destructive]:focus:ring-red-400 group-[.destructive]:focus:ring-offset-red-600"
          {...{ "toast-close": "" }}>
          <X className="h-4 w-4" />
        </Toast.Close>
      </Toast.Root>
    )
  }
  const toasts = (
    <Toast.Provider>
      {content}
      <Toast.Viewport className="fixed top-0 z-[100] flex max-h-screen w-full flex-col-reverse p-4 sm:bottom-0 sm:right-0 sm:top-auto sm:flex-col md:max-w-[420px]" />
    </Toast.Provider>
  )
  return modal ? createPortal(toasts, modal) : toasts
}
