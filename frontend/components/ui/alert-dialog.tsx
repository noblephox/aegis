"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"

function AlertDialog({
  onOpenChange,
  ...props
}: AlertDialogPrimitive.Root.Props) {
  const handleOpenChange: AlertDialogPrimitive.Root.Props["onOpenChange"] = (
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
      // closing the parent AlertDialog / ConfirmDialog.
      eventDetails.cancel()
      eventDetails.allowPropagation()
      return
    }
    onOpenChange?.(nextOpen, eventDetails)
  }
  return (
    <AlertDialogPrimitive.Root
      data-slot="alert-dialog"
      onOpenChange={handleOpenChange}
      {...props}
    />
  )
}

function AlertDialogTrigger({ ...props }: AlertDialogPrimitive.Trigger.Props) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  )
}

function AlertDialogPortal({ ...props }: AlertDialogPrimitive.Portal.Props) {
  return (
    <ViewTransition default="none">
      <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
    </ViewTransition>
  )
}

function AlertDialogOverlay({
  className,
  ...props
}: AlertDialogPrimitive.Backdrop.Props) {
  return (
    <AlertDialogPrimitive.Backdrop
      data-slot="alert-dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-backdrop transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] supports-backdrop-filter:backdrop-blur-xs data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-120",
        className
      )}
      {...props}
    />
  )
}

const ALERT_DIALOG_SIZE = {
  sm: "sm:max-w-xs",
  default: "sm:max-w-sm",
} as const

function containsAlertDialogBody(children: React.ReactNode): boolean {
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
      child.type === AlertDialogBody ||
      child.props["data-slot"] === "alert-dialog-body"
    ) {
      found = true
      return
    }
    if (
      child.type === AlertDialog ||
      child.type === AlertDialogContent ||
      child.type === AlertDialogPortal
    ) {
      return
    }
    if (
      child.props.children !== undefined &&
      containsAlertDialogBody(child.props.children)
    ) {
      found = true
    }
  })
  return found
}

function AlertDialogContent({
  className,
  children,
  size = "default",
  ...props
}: AlertDialogPrimitive.Popup.Props & {
  size?: keyof typeof ALERT_DIALOG_SIZE
}) {
  const hasBody = containsAlertDialogBody(children)
  const layout = hasBody ? "3-zone" : "scroll"

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Popup
        data-slot="alert-dialog-content"
        data-size={size}
        data-layout={layout}
        className={cn(
          "group/alert-dialog-content fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-0 overflow-clip rounded-xl border border-popup-line bg-popover bg-clip-border p-0 text-sm text-popover-foreground shadow-popup transition-[opacity,scale,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-hidden data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-120",
          // Plain width utilities (matching DialogContent) so a caller's `sm:max-w-*` wins cleanly.
          ALERT_DIALOG_SIZE[size],
          // Local edit: match DialogContent nested backdrop step-back.
          "data-nested-dialog-open:scale-[0.98] data-nested-dialog-open:brightness-(--nested-modal-brightness)",
          className
        )}
        {...props}
      >
        {hasBody ? (
          children
        ) : (
          <div
            data-slot="alert-dialog-scroll"
            tabIndex={0}
            className="grid min-h-0 flex-auto grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) scroll-pt-20 scroll-pb-16 outline-none *:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)] [&:not(:has([data-slot=alert-dialog-footer]))]:pb-4 [&:not(:has([data-slot=alert-dialog-header]:not(.sr-only)))]:pt-4 [scrollbar-color:var(--scrollbar)_transparent] [scrollbar-width:thin] hover:[scrollbar-color:var(--scrollbar-hover)_transparent]"
          >
            {children}
          </div>
        )}
      </AlertDialogPrimitive.Popup>
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const srOnly = typeof className === "string" && /\bsr-only\b/.test(className)
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        !srOnly &&
          "group/alert-dialog-header grid min-w-0 place-items-start gap-1 bg-popover text-left group-data-[layout=3-zone]/alert-dialog-content:shrink-0 group-data-[layout=3-zone]/alert-dialog-content:border-b group-data-[layout=3-zone]/alert-dialog-content:border-border group-data-[layout=3-zone]/alert-dialog-content:px-(--overlay-px) group-data-[layout=3-zone]/alert-dialog-content:py-3.5 group-data-[layout=scroll]/alert-dialog-content:sticky group-data-[layout=scroll]/alert-dialog-content:top-0 group-data-[layout=scroll]/alert-dialog-content:z-10 group-data-[layout=scroll]/alert-dialog-content:-mx-(--overlay-px) group-data-[layout=scroll]/alert-dialog-content:border-b group-data-[layout=scroll]/alert-dialog-content:border-border group-data-[layout=scroll]/alert-dialog-content:px-(--overlay-px) group-data-[layout=scroll]/alert-dialog-content:py-3.5 has-data-[slot=alert-dialog-media]:grid-cols-[auto_minmax(0,1fr)] has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 has-data-[slot=alert-dialog-media]:not-has-data-[slot=alert-dialog-description]:grid-rows-1 has-data-[slot=alert-dialog-media]:not-has-data-[slot=alert-dialog-description]:items-center",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogBody({
  className,
  tabIndex,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-body"
      tabIndex={tabIndex ?? 0}
      className={cn(
        "grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) py-4 scroll-py-2 outline-none *:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)] [scrollbar-color:var(--scrollbar)_transparent] [scrollbar-width:thin] hover:[scrollbar-color:var(--scrollbar-hover)_transparent]",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-overlay-band px-(--overlay-px) py-3 group-data-[layout=3-zone]/alert-dialog-content:shrink-0 group-data-[layout=scroll]/alert-dialog-content:sticky group-data-[layout=scroll]/alert-dialog-content:bottom-0 group-data-[layout=scroll]/alert-dialog-content:z-10 group-data-[layout=scroll]/alert-dialog-content:-mx-(--overlay-px) sm:flex-row sm:justify-end pointer-coarse:[&_[data-slot=button]]:h-10 pointer-coarse:[&_[data-slot=button]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4 pointer-coarse:[&_[data-slot=alert-dialog-cancel]]:h-10 pointer-coarse:[&_[data-slot=alert-dialog-cancel]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4 pointer-coarse:[&_[data-slot=alert-dialog-action]]:h-10 pointer-coarse:[&_[data-slot=alert-dialog-action]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogMedia({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted group-has-data-[slot=alert-dialog-description]/alert-dialog-header:row-span-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 *:[svg:not([class*='size-'])]:size-6",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        "min-w-0 font-heading text-base leading-6 font-medium text-balance [overflow-wrap:anywhere] group-has-data-[slot=alert-dialog-media]/alert-dialog-header:col-start-2",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(
        "text-sm leading-5 text-pretty text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogAction({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      data-slot="alert-dialog-action"
      className={cn(className)}
      {...props}
    />
  )
}

function AlertDialogCancel({
  className,
  variant = "outline",
  size = "default",
  ...props
}: AlertDialogPrimitive.Close.Props &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-cancel"
      className={cn(className)}
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
}
