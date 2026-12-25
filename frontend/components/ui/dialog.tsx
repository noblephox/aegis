"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

/**
 * The second half of a double click, landing on the backdrop: the first half
 * opened the popup, so it is not a click outside. For Dialog, Sheet, Drawer.
 */
function isSecondClickOutside({
  reason,
  event,
}: {
  reason: string
  event: Event
}): boolean {
  return reason === "outside-press" && (event as UIEvent).detail > 1
}

/**
 * For the portals of Dialog, Sheet and Drawer: in Firefox a tap beside the
 * popup leaves the focus in it. There a whole tap arrives at once, and the
 * focus going out with its mousedown makes Base UI (1.9) take the click right
 * behind it for one inside: the first tap closed nothing. Only on their own
 * layers beside the popup (shade, viewport); a select open over it closes its
 * own way. `mozInputSource` is Firefox's alone; 5 is touch.
 */
const TAP_BESIDE = {
  onMouseDown: (event: React.MouseEvent) => {
    const target = event.target as Element
    if (
      (event.nativeEvent as { mozInputSource?: number }).mozInputSource === 5 &&
      target.closest("[data-base-ui-portal]") === event.currentTarget &&
      !target.closest("[role=dialog]")
    ) {
      event.preventDefault()
    }
  },
}

function Dialog({ onOpenChange, ...props }: DialogPrimitive.Root.Props) {
  const handleOpenChange: DialogPrimitive.Root.Props["onOpenChange"] = (
    nextOpen,
    eventDetails
  ) => {
    if (
      !nextOpen &&
      eventDetails.reason === "escape-key" &&
      typeof document !== "undefined" &&
      document.querySelector(
        '[data-slot="tooltip-content"][data-open]:not([data-ending-style]):not([data-closed])'
      )
    ) {
      // Let the topmost open Tooltip consume the first Escape press without
      // closing the parent Dialog.
      eventDetails.cancel()
      eventDetails.allowPropagation()
      return
    }
    if (!nextOpen && isSecondClickOutside(eventDetails)) {
      eventDetails.cancel()
      return
    }
    onOpenChange?.(nextOpen, eventDetails)
  }
  return (
    <DialogPrimitive.Root
      data-slot="dialog"
      onOpenChange={handleOpenChange}
      {...props}
    />
  )
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return (
    <DialogPrimitive.Portal
      data-slot="dialog-portal"
      {...TAP_BESIDE}
      {...props}
    />
  )
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-backdrop transition-opacity duration-150 ease-out data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

/**
 * Centred when it opens, then the top edge stays: what appears or goes inside
 * (an error, a hint) moves only the bottom edge, never the field being typed
 * in. Worked out from the height at opening (`openHeightRef`), so a resized
 * window centres it again.
 */
const DIALOG_TOP =
  "[--dialog-top:max(1rem,50dvh_-_var(--open-h,100dvh)_/_2)] top-(--dialog-top) max-h-[calc(100dvh-1rem-var(--dialog-top))]"

/**
 * `openerRef` that also puts the popup's height at opening in `--open-h`,
 * before it is painted.
 */
function openHeightRef(
  ref: React.Ref<HTMLDivElement> | undefined
): React.RefCallback<HTMLDivElement> {
  return (popup) => {
    // Once: a later render hands the same popup in again.
    if (popup && !popup.style.getPropertyValue("--open-h")) {
      // Its full height, not cut to a low window: that window may grow.
      popup.style.setProperty("--dialog-top", "-9999px")
      popup.style.setProperty("--open-h", `${popup.offsetHeight}px`)
      popup.style.removeProperty("--dialog-top")
    }
    return openerRef(ref)(popup)
  }
}

/** What was last pressed, and the page's title then: which page it was on. */
let pressed: Element | null = null
let pressedOn: Element | null = null
if (typeof document !== "undefined") {
  const note = (event: Event) => {
    pressed = event.target instanceof Element ? event.target : null
    pressedOn = document.querySelector("#main h1")
  }
  for (const type of ["pointerdown", "keydown", "click"])
    document.addEventListener(type, note, { capture: true, passive: true })
}

const stoodIn = new WeakSet<Element>()

/**
 * A dialog that came with its page (`?inspect=<id>`, by a link or a load) has
 * no opener on it to give the focus back to. Base UI then took what had the
 * focus: `#main`, whose first button or search box it focuses, also on the
 * page that Back leads to. So the page's title takes the place of the opener,
 * before the dialog takes the focus. Told by the last press: it was on another
 * page, or there was none. A pressed row that Safari does not focus is not
 * swapped for the title. For the refs of Dialog, AlertDialog, Sheet, Drawer.
 */
function standInOpener(popup: Element) {
  // Once: a later render hands the same popup in again.
  if (stoodIn.has(popup)) return
  stoodIn.add(popup)
  const title = document.querySelector<HTMLElement>("#main h1")
  // Pressed in a popup that closes or is gone (the palette): no opener either.
  const popupBefore = pressed?.closest("[role$=dialog]")
  const leaves =
    popupBefore &&
    !(popupBefore.isConnected && popupBefore.hasAttribute("data-open"))
  if (!title || (title === pressedOn && !leaves)) return
  const active = document.activeElement
  // A control of this page has the focus already (an autoFocus field).
  if (active?.parentElement?.closest("#main")) return
  // Opened over another one: back into that.
  const open = document.querySelectorAll("[role$=dialog][data-open]")
  if (Array.from(open).some((other) => other !== popup)) return
  if (!title.hasAttribute("tabindex")) title.setAttribute("tabindex", "-1")
  title.focus({ preventScroll: true })
}

/** A popup's ref that also names its opener; `ref` is the caller's own. */
function openerRef(
  ref: React.Ref<HTMLDivElement> | undefined
): React.RefCallback<HTMLDivElement> {
  return (popup) => {
    if (popup) standInOpener(popup)
    if (typeof ref === "function") return ref(popup)
    if (ref) ref.current = popup
  }
}

/**
 * Where a dialog starts when its caller names no `initialFocus`: a form in its
 * first field, on touch on the dialog itself. Any other as Base UI does it:
 * on the first thing in it, opened by touch on the dialog itself.
 */
function startIn(
  popup: HTMLElement | null,
  openedBy: string
): HTMLElement | true {
  if (
    popup &&
    (openedBy === "touch" ||
      // Opened from state, `openedBy` is empty: ask the device.
      (popup.querySelector("form") &&
        window.matchMedia?.("(pointer: coarse)")?.matches))
  ) {
    return popup
  }
  return (
    Array.from(
      popup?.querySelectorAll<HTMLElement>(
        "form [data-slot=field] :is(input, textarea, button)"
      ) ?? []
    ).find((el) => el.tabIndex >= 0 && !el.matches(":disabled")) ?? true
  )
}

const DIALOG_SIZE = {
  sm: "sm:max-w-[min(24rem,calc(100%-2rem))]",
  default: "sm:max-w-[min(32rem,calc(100%-2rem))]",
  lg: "sm:max-w-[min(42rem,calc(100%-2rem))]",
  xl: "sm:max-w-[min(56rem,calc(100%-2rem))]",
} as const

function containsDialogBody(children: React.ReactNode): boolean {
  let found = false
  React.Children.forEach(children, (child) => {
    if (
      found ||
      !React.isValidElement<{
        children?: React.ReactNode
        "data-slot"?: string
      }>(child)
    ) {
      return
    }
    if (
      child.type === DialogBody ||
      child.props["data-slot"] === "dialog-body"
    ) {
      found = true
      return
    }
    if (
      child.type === Dialog ||
      child.type === DialogContent ||
      child.type === DialogPortal
    ) {
      return
    }
    if (
      child.props.children !== undefined &&
      containsDialogBody(child.props.children)
    ) {
      found = true
    }
  })
  return found
}

/**
 * One way out, and the parts decide which: a dialog that only shows something
 * has a cross; one with a DialogFooter (Cancel and the action) has none.
 * Escape and a click outside close both. `showCloseButton={false}` is for a
 * dialog that draws its own (the command palette).
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "default",
  initialFocus,
  ref,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** Dialog width preset (`default` = `sm:max-w-lg` / 512px so inspection popups fit without scrolling). */
  size?: keyof typeof DIALOG_SIZE
}) {
  // Dialogs containing `<DialogBody>` always use a true 3-zone flex column
  // (pinned header, dedicated scrollable body, pinned footer). Callers without
  // `<DialogBody>` that take full control of layout/scrolling (CommandPalette
  // `p-0`, fixed-height code previews `overflow-hidden` / `grid-rows-*`) keep
  // a direct grid popup. Legacy dialogs without `<DialogBody>` fall back to a
  // hardened single scroll container.
  const hasBody = containsDialogBody(children)
  const hasCustomLayout =
    !hasBody &&
    typeof className === "string" &&
    /(?:^|\s)(?:(?:p-0|overflow-hidden|overflow-clip)(?=$|\s|!)|grid-rows-)/.test(
      className
    )
  const isZeroPadCustom =
    hasCustomLayout &&
    typeof className === "string" &&
    /(?:^|\s)p-0(?=$|\s|!)/.test(className)
  const layout = hasBody ? "3-zone" : hasCustomLayout ? "custom" : "scroll"
  const popup = React.useRef<HTMLDivElement>(null)

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={(node) => {
          popup.current = node
          return openHeightRef(ref)(node)
        }}
        initialFocus={
          initialFocus ?? ((openedBy) => startIn(popup.current, openedBy))
        }
        data-slot="dialog-content"
        data-size={size}
        data-layout={layout}
        className={cn(
          "group/dialog-content fixed left-1/2 z-50 w-full max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-xl border border-popup-line bg-popover bg-clip-border text-sm text-popover-foreground shadow-popup outline-hidden transition-[opacity,scale,filter] duration-150 ease-out data-ending-style:pointer-events-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-[0.97] data-starting-style:opacity-0",
          DIALOG_TOP,
          hasCustomLayout
            ? "grid gap-4 overflow-y-auto overscroll-contain p-(--overlay-px)"
            : "flex flex-col gap-0 overflow-clip p-0",
          DIALOG_SIZE[size],
          "[--close-room:var(--overlay-px)]",
          showCloseButton &&
            "not-has-[[data-slot=dialog-footer]]:[--close-room:--spacing(12)]",
          // Local edit: a dialog asking over this one (leave-guard.tsx) has no
          // backdrop of its own, so this one steps back by itself.
          "data-nested-dialog-open:scale-[0.98] data-nested-dialog-open:brightness-(--nested-modal-brightness)",
          className
        )}
        {...props}
      >
        {hasCustomLayout || hasBody ? (
          children
        ) : (
          <div
            data-slot="dialog-scroll"
            tabIndex={0}
            className="grid min-h-0 flex-auto scroll-pt-20 scroll-pb-16 [scrollbar-width:thin] [scrollbar-color:var(--scrollbar)_transparent] grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) outline-none *:min-w-0 hover:[scrollbar-color:var(--scrollbar-hover)_transparent] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset [&:not(:has([data-slot=dialog-footer]))]:pb-4 [&:not(:has([data-slot=dialog-header]:not(.sr-only)))]:pt-4"
          >
            {children}
          </div>
        )}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                // Local edit: top-2 centres the cross on the title's first
                // 24px line (py-3 header), top-3 right-3 in a padded custom popup.
                className={cn(
                  "absolute top-2 right-2 z-20 text-muted-foreground group-has-[[data-slot=dialog-footer]]/dialog-content:hidden hover:text-foreground",
                  hasCustomLayout && !isZeroPadCustom && "top-3 right-3"
                )}
                size="icon"
              />
            }
          >
            <XIcon aria-hidden />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  const srOnly = typeof className === "string" && /\bsr-only\b/.test(className)
  return (
    <div
      data-slot="dialog-header"
      // Local edit: symmetric py-3 header matching Sheet/Drawer; `--close-room`
      // (DialogContent) keeps the title off the cross where there is one.
      className={cn(
        !srOnly &&
          "flex min-w-0 flex-col gap-1 bg-popover group-data-[layout=3-zone]/dialog-content:shrink-0 group-data-[layout=3-zone]/dialog-content:border-b group-data-[layout=3-zone]/dialog-content:border-border group-data-[layout=3-zone]/dialog-content:px-(--overlay-px) group-data-[layout=3-zone]/dialog-content:py-3 group-data-[layout=3-zone]/dialog-content:pr-(--close-room) group-data-[layout=custom]/dialog-content:pt-0 group-data-[layout=custom]/dialog-content:pr-[calc(var(--close-room)-var(--overlay-px))] group-data-[layout=scroll]/dialog-content:sticky group-data-[layout=scroll]/dialog-content:top-0 group-data-[layout=scroll]/dialog-content:z-10 group-data-[layout=scroll]/dialog-content:-mx-(--overlay-px) group-data-[layout=scroll]/dialog-content:border-b group-data-[layout=scroll]/dialog-content:border-border group-data-[layout=scroll]/dialog-content:px-(--overlay-px) group-data-[layout=scroll]/dialog-content:py-3 group-data-[layout=scroll]/dialog-content:pr-(--close-room) group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:border-b group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:border-border group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:px-(--overlay-px) group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:py-3 group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:pr-(--close-room)",
        className
      )}
      {...props}
    />
  )
}

function DialogBody({
  className,
  scrollable = true,
  tabIndex,
  ...props
}: React.ComponentProps<"div"> & {
  /** Set false when a child surface (such as `<CodeBlockContent>`) owns scrolling. */
  scrollable?: boolean
}) {
  return (
    <div
      data-slot="dialog-body"
      tabIndex={scrollable ? (tabIndex ?? 0) : tabIndex}
      className={cn(
        scrollable
          ? "grid min-h-0 flex-1 scroll-py-2 [scrollbar-width:thin] [scrollbar-color:var(--scrollbar)_transparent] grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) py-4 outline-none *:min-w-0 hover:[scrollbar-color:var(--scrollbar-hover)_transparent] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
          : "flex min-h-0 flex-1 flex-col overflow-hidden px-(--overlay-px) py-4",
        className
      )}
      {...props}
    />
  )
}

/** For a dialog with an action: Cancel, then the action. It takes the cross's place. */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // Pinned bottom in 3-zone mode; sticky bottom-0 in legacy scroll mode.
        // Wraps compactly on narrow phones instead of stacking 3 buttons into 161px.
        "flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-overlay-band p-(--overlay-px) group-data-[layout=3-zone]/dialog-content:shrink-0 group-data-[layout=custom]/dialog-content:-mx-(--overlay-px) group-data-[layout=custom]/dialog-content:-mb-(--overlay-px) group-data-[layout=scroll]/dialog-content:sticky group-data-[layout=scroll]/dialog-content:bottom-0 group-data-[layout=scroll]/dialog-content:z-10 group-data-[layout=scroll]/dialog-content:-mx-(--overlay-px) group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:mx-0 group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:mb-0 sm:flex-row sm:justify-end pointer-coarse:[&_[data-slot=button]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4 pointer-coarse:[&_[data-slot=dialog-close]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "min-w-0 font-heading text-base leading-6 font-medium text-balance [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm leading-5 text-pretty text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  DIALOG_TOP,
  TAP_BESIDE,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  isSecondClickOutside,
  openerRef,
  openHeightRef,
}
