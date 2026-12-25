"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  isSecondClickOutside,
  openerRef,
  TAP_BESIDE,
} from "@/components/ui/dialog"
import { XIcon } from "lucide-react"

function Sheet({ onOpenChange, ...props }: SheetPrimitive.Root.Props) {
  const handleOpenChange: SheetPrimitive.Root.Props["onOpenChange"] = (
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
      // closing the parent Sheet.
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
    <SheetPrimitive.Root
      data-slot="sheet"
      onOpenChange={handleOpenChange}
      {...props}
    />
  )
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return (
    <SheetPrimitive.Portal
      data-slot="sheet-portal"
      {...TAP_BESIDE}
      {...props}
    />
  )
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-backdrop transition-opacity duration-250 ease-(--ease-drawer) data-ending-style:pointer-events-none data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ref,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        ref={openerRef(ref)}
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          // Local edit: no gap between the parts; the header's own padding
          // is the 16px under the heading (with the gap it read 32px).
          "group/sheet-content fixed z-50 flex flex-col overflow-clip overscroll-contain border-popup-line bg-popover bg-clip-border text-sm text-popover-foreground shadow-popup outline-hidden transition-[translate,filter] duration-250 ease-(--ease-drawer) data-ending-style:pointer-events-none data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:max-h-[85dvh] data-[side=bottom]:rounded-t-xl data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-full data-[side=bottom]:data-starting-style:translate-y-full data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:border-r data-[side=left]:data-ending-style:-translate-x-full data-[side=left]:data-starting-style:-translate-x-full data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-full data-[side=right]:data-starting-style:translate-x-full data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:max-h-[85dvh] data-[side=top]:rounded-b-xl data-[side=top]:border-b data-[side=top]:data-ending-style:-translate-y-full data-[side=top]:data-starting-style:-translate-y-full motion-reduce:transition-none",
          // Local edit: plain widths, so a caller's own (`sm:max-w-lg`) wins;
          // behind a data-[side] prefix they outranked it.
          (side === "left" || side === "right") && "w-3/4 sm:max-w-sm",
          // Local edit: a SheetFooter takes the cross's place, as in Dialog.
          "[--close-room:var(--overlay-px)]",
          showCloseButton &&
            "not-has-[[data-slot=sheet-footer]]:[--close-room:--spacing(12)]",
          // Local edit: a dialog asking over this one (leave-guard.tsx) has no
          // backdrop of its own, so this one steps back by itself.
          "data-nested-dialog-open:brightness-(--nested-modal-brightness)",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                // Local edit: placed as Dialog's cross.
                className="absolute top-2 right-2 z-10 text-muted-foreground group-has-[[data-slot=sheet-footer]]/sheet-content:hidden hover:text-foreground"
                size="icon"
              />
            }
          >
            <XIcon aria-hidden />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  const srOnly = typeof className === "string" && /\bsr-only\b/.test(className)
  return (
    <div
      data-slot="sheet-header"
      // Local edit: `--close-room` keeps the title off the cross where there is one.
      className={cn(
        !srOnly &&
          "flex shrink-0 flex-col gap-1 border-b border-border px-(--overlay-px) py-3 pr-(--close-room)",
        className
      )}
      {...props}
    />
  )
}

function SheetBody({
  className,
  tabIndex,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      tabIndex={tabIndex ?? 0}
      className={cn(
        "min-h-0 flex-1 scroll-py-2 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
        className
      )}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        "mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-overlay-band p-(--overlay-px) pb-[max(var(--overlay-px),env(safe-area-inset-bottom))] group-data-[side=top]/sheet-content:pb-(--overlay-px) sm:flex-row sm:justify-end pointer-coarse:[&_[data-slot=button]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4 pointer-coarse:[&_[data-slot=sheet-close]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
        className
      )}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "min-w-0 font-heading text-base leading-6 font-medium text-balance [overflow-wrap:anywhere] text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn(
        "text-sm leading-5 text-pretty text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
