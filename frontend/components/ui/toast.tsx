"use client"

import * as React from "react"
import { Toast as ToastPrimitive } from "@base-ui/react/toast"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  XIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react"

const manager = ToastPrimitive.createToastManager()

// Local edit: a toast belongs to the page it was raised on (or the
// page a create/save redirects to). Each one counts page changes; the
// second one closes it, so "Created selector" doesn't ride along to the
// next form as if it were news about that page. One that is updated
// (Undo: "Restored ...") is news again and starts over.
const live = new Map<string, { pages: number; timeout?: number }>()
let held = false
const toast: typeof manager = {
  ...manager,
  add: (options) => {
    const id = manager.add(held ? { ...options, timeout: 0 } : options)
    live.set(id, { pages: 0, timeout: options.timeout })
    return id
  },
  update: (id, updates) => {
    const entry = live.get(id)
    if (typeof updates === "function" || !entry)
      return manager.update(id, updates)
    entry.pages = 0
    if ("timeout" in updates) entry.timeout = updates.timeout
    manager.update(id, held ? { ...updates, timeout: 0 } : updates)
  },
  close: (id) => {
    if (id) live.delete(id)
    else live.clear()
    manager.close(id)
  },
}

/** Call on every pathname change (the shell does). */
function toastsOnPageChange() {
  for (const [id, entry] of live) {
    if (entry.pages >= 1) toast.close(id)
    else entry.pages += 1
  }
}

/**
 * While a page is on its way (the shell says so) no toast runs out: after a
 * delete on a slow line, Undo was gone before the list had arrived. Each has
 * its whole time again from then on.
 */
function toastsWaitForPage(waiting: boolean) {
  if (held === waiting) return
  held = waiting
  for (const [id, { timeout }] of live)
    manager.update(id, { timeout: held ? 0 : timeout })
}

function ToastProvider({ ...props }: ToastPrimitive.Provider.Props) {
  return <ToastPrimitive.Provider {...props} />
}

function ToastPortal({ ...props }: ToastPrimitive.Portal.Props) {
  return <ToastPrimitive.Portal data-slot="toast-portal" {...props} />
}

// Local edit: F6 (Base UI's region key) lands on the frontmost toast's
// action (Undo), not on the bare viewport, so one key reaches it. Base UI
// pauses the timers while focus is inside and returns focus where it was
// when the toast closes.
function useF6ToAction() {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "F6" || event.metaKey || event.ctrlKey || event.altKey)
        return
      // After Base UI's own handler has moved focus to the viewport.
      setTimeout(() => {
        const viewport = document.activeElement
        if (!(viewport instanceof HTMLElement)) return
        if (viewport.getAttribute("data-slot") !== "toast-viewport") return
        const toasts = Array.from(
          viewport.querySelectorAll<HTMLElement>(
            "[data-slot=toast]:not([data-ending-style]):not([data-limited])"
          )
        )
        // The frontmost toast is the one with the lowest --toast-index.
        const front = toasts.sort(
          (a, b) =>
            Number(a.style.getPropertyValue("--toast-index") || 0) -
            Number(b.style.getPropertyValue("--toast-index") || 0)
        )[0]
        const target =
          front?.querySelector<HTMLElement>("[data-slot=toast-action]") ?? front
        target?.focus({ preventScroll: true })
      }, 0)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}

// Local edit: Base UI gives focus back only to where F6 was pressed. Whoever
// came with Tab and closes the last toast goes back to where Tab was pressed.
function useReturnFocus() {
  const { toasts } = ToastPrimitive.useToastManager()
  const cameFrom = React.useRef<HTMLElement | null>(null)
  const allClosing = toasts.every((one) => one.transitionStatus === "ending")
  React.useEffect(() => {
    if (allClosing && document.activeElement?.closest("[data-slot=toast]"))
      cameFrom.current?.focus({ preventScroll: true })
  }, [allClosing])
  return (event: React.FocusEvent<HTMLElement>) => {
    const from = event.relatedTarget
    if (from instanceof HTMLElement && !event.currentTarget.contains(from))
      cameFrom.current = from
  }
}

const PHONE_TOAST_QUERY = "(max-width: 639.98px)"

function subscribePhone(onChange: () => void) {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {}
  }
  const mql = window.matchMedia(PHONE_TOAST_QUERY)
  mql.addEventListener("change", onChange)
  return () => mql.removeEventListener("change", onChange)
}

function getPhoneSnapshot() {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false
  }
  return window.matchMedia(PHONE_TOAST_QUERY).matches
}

function getPhoneServerSnapshot() {
  return false
}

function useIsPhone() {
  return React.useSyncExternalStore(
    subscribePhone,
    getPhoneSnapshot,
    getPhoneServerSnapshot
  )
}

function ToastViewport({ className, ...props }: ToastPrimitive.Viewport.Props) {
  useF6ToAction()
  const returnFocus = useReturnFocus()
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      onFocus={returnFocus}
      className={cn(
        "pointer-events-none fixed top-[calc(env(safe-area-inset-top,0px)+var(--shell-bar-h,0px)+0.75rem)] right-[max(1rem,env(safe-area-inset-right,0px))] bottom-auto left-[max(1rem,env(safe-area-inset-left,0px))] z-70 mx-auto w-auto max-w-sm outline-hidden sm:top-auto sm:right-4 sm:bottom-4 sm:left-auto sm:mx-0 sm:w-full",
        className
      )}
      {...props}
    />
  )
}

function Toast({
  className,
  swipeDirection,
  ...props
}: ToastPrimitive.Root.Props) {
  const isPhone = useIsPhone()
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      swipeDirection={
        swipeDirection ?? (isPhone ? ["up", "right"] : ["down", "right"])
      }
      // Local edit: a press on a toast leaves the cursor where it was, in the
      // field of an open dialog too.
      onMouseDown={(event) => event.preventDefault()}
      // Local edit: Escape closes this toast and nothing behind it: a dialog
      // listens on the document. Base UI's own handler still runs.
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation()
      }}
      className={cn(
        "group/toast pointer-events-auto absolute top-0 right-0 bottom-auto z-[calc(1000-var(--toast-index))] w-full origin-top rounded-xl border border-popup-line bg-popover bg-clip-border text-popover-foreground shadow-toast outline-hidden select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-halo data-behind:shadow-toast-behind data-ending-style:will-change-transform data-starting-style:will-change-transform data-swiping:will-change-transform data-[type=error]:not-focus-visible:border-danger-button-edge sm:top-auto sm:bottom-0 sm:origin-bottom",
        "[--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))] [--peek:0.5rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))] sm:[--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]",
        "h-(--height) [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_var(--transition-duration-200)_var(--ease-out),opacity_var(--transition-duration-200)_var(--ease-out),height_var(--transition-duration-200)_var(--ease-out)] sm:[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))]",
        "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
        // Behind stacked cards stay opaque (content hides via ToastContent, limit hides via data-limited).
        "data-expanded:opacity-100",
        "data-ending-style:pointer-events-none data-ending-style:opacity-0 data-expanded:data-ending-style:opacity-0 data-limited:opacity-0 data-starting-style:[transform:translateY(-100%)] data-starting-style:opacity-0 sm:data-starting-style:[transform:translateY(100%)]",
        "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction]):not([data-expanded])]:[transform:translateY(-100%)] sm:[&[data-ending-style]:not([data-limited]):not([data-swipe-direction]):not([data-expanded])]:[transform:translateY(100%)]",
        "[&[data-ending-style][data-expanded]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(calc(var(--offset-y)-0.5rem))_scale(0.96)]",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        className
      )}
      {...props}
    />
  )
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
  return (
    <ToastPrimitive.Content
      data-slot="toast-content"
      className={cn(
        "flex h-full items-start gap-3 overflow-clip p-3 transition-opacity duration-150 ease-out data-behind:opacity-0 data-expanded:opacity-100",
        className
      )}
      {...props}
    />
  )
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      className={cn(
        "font-heading text-sm font-medium [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    />
  )
}

function ToastDescription({
  className,
  ...props
}: ToastPrimitive.Description.Props) {
  return (
    <ToastPrimitive.Description
      data-slot="toast-description"
      className={cn(
        "text-xs leading-normal [overflow-wrap:anywhere] text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function ToastAction({
  className,
  render = <Button variant="outline" />,
  ...props
}: ToastPrimitive.Action.Props) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      render={render}
      className={cn("shrink-0", className)}
      {...props}
    />
  )
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon" />,
  ...props
}: ToastPrimitive.Close.Props) {
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      aria-label="Close toast"
      render={render}
      className={cn(
        // As far from the end side as from the top: 10px round its square.
        "relative -mr-0.5 shrink-0 text-muted-foreground hover:text-foreground",
        className
      )}
      {...props}
    >
      {/* Local edit: as large as the title's letters (14px). */}
      {children ?? <XIcon className="size-3.5" aria-hidden="true" />}
    </ToastPrimitive.Close>
  )
}

function ToastIcon({ type }: { type: string | undefined }) {
  let icon: React.ReactNode = null
  let chipClass = ""

  if (type === "success") {
    icon = <CircleCheckIcon aria-hidden="true" />
    chipClass = "border border-ok-edge bg-ok-bg bg-clip-border text-ok-fg"
  }

  if (type === "info") {
    icon = <InfoIcon aria-hidden="true" />
    chipClass = "border border-info-edge bg-info-bg bg-clip-border text-info-fg"
  }

  if (type === "warning") {
    icon = <TriangleAlertIcon aria-hidden="true" />
    chipClass = "border border-warn-edge bg-warn-bg bg-clip-border text-warn-fg"
  }

  if (type === "error") {
    icon = <OctagonXIcon aria-hidden="true" />
    chipClass =
      "border border-danger-edge bg-danger-bg bg-clip-border text-danger-fg"
  }

  if (type === "loading") {
    icon = (
      <Loader2Icon
        data-slot="spinner"
        className="animate-spin"
        aria-hidden="true"
      />
    )
    chipClass = "border border-pill-line bg-pill bg-clip-border text-foreground"
  }

  if (!icon) {
    return null
  }

  return (
    <span
      data-slot="toast-icon"
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        chipClass
      )}
    >
      {icon}
    </span>
  )
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager()

  return toasts.map((toastItem) => (
    <Toast key={toastItem.id} toast={toastItem}>
      <ToastContent>
        <ToastIcon type={toastItem.type} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
          <ToastTitle />
          <ToastDescription />
          {toastItem.actionProps ? (
            <span className="sr-only">Press F6 to reach it.</span>
          ) : null}
        </div>
        {/* As high as the title's line, whatever is in it: an action is centred
            on that line, and the cross stays where it is without one. */}
        <div className="flex h-7 shrink-0 items-center gap-1.5 pointer-coarse:gap-2">
          {toastItem.actionProps ? (
            // Local edit: the key that reaches the action, for keyboard
            // users who can see; hidden on touch screens.
            <Kbd
              aria-hidden
              className="shrink-0 group-focus-within/toast:hidden pointer-coarse:hidden"
            >
              F6
            </Kbd>
          ) : null}
          <ToastAction aria-keyshortcuts="F6" />
          <ToastClose />
        </div>
      </ToastContent>
    </Toast>
  ))
}

function Toaster({
  children,
  toastManager = toast,
  ...props
}: ToastPrimitive.Provider.Props) {
  return (
    <ToastProvider toastManager={toastManager} {...props}>
      {children}
      <ToastPortal>
        <ToastViewport>
          <ToastList />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  )
}

const createToastManager = ToastPrimitive.createToastManager
const useToastManager = ToastPrimitive.useToastManager

export {
  Toaster,
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  createToastManager,
  toast,
  toastsOnPageChange,
  toastsWaitForPage,
  useToastManager,
}
