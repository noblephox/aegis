"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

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
  // Out of any page transition's naming (inert unless a panel wraps its pages
  // in a <ViewTransition>; docs/DESIGN_GUIDELINES.md §9 Page transitions).
  return (
    <ViewTransition default="none">
      <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
    </ViewTransition>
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
        "fixed inset-0 isolate z-50 bg-backdrop transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] supports-backdrop-filter:backdrop-blur-xs data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:opacity-0",
        className
      )}
      {...props}
    />
  )
}

const DIALOG_SIZE = {
  sm: "sm:max-w-sm",
  default: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-4xl",
} as const

function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "default",
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** Dialog width preset (`default` = `sm:max-w-lg` / 512px so inspection popups fit without scrolling). */
  size?: keyof typeof DIALOG_SIZE
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        data-size={size}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto overscroll-contain rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-popup ring-1 transition-[opacity,scale,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-120",
          DIALOG_SIZE[size],
          // Local edit: a dialog asking over this one (leave-guard.tsx) has no
          // backdrop of its own, so this one steps back by itself.
          "data-nested-dialog-open:scale-[0.98] data-nested-dialog-open:brightness-50",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-3.5 right-3 z-20 text-muted-foreground hover:text-foreground"
                size="icon-sm"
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
  return (
    <div
      data-slot="dialog-header"
      // Local edit: pr-8 reserves space for the top-right close button.
      className={cn("flex flex-col gap-1 pr-8", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // Sticky at the dialog's bottom edge (round 4: a dialog taller than a
        // phone hid its primary action below the fold); opaque, so the body
        // scrolling under it never shows through.
        "sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-overlay-band px-4 py-3 sm:flex-row sm:justify-end pointer-coarse:*:data-[slot=button]:h-10 pointer-coarse:*:data-[slot=button]:px-4 pointer-coarse:*:data-[slot=dialog-close]:h-10 pointer-coarse:*:data-[slot=dialog-close]:px-4",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-6 font-medium",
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
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
