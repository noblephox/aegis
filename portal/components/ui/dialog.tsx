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
  // in a <ViewTransition>; docs/DESIGN_GUIDELINES.md §7 Motion Budget).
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
        "fixed inset-0 isolate z-50 bg-backdrop transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] supports-backdrop-filter:backdrop-blur-xs data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-120",
        className
      )}
      {...props}
    />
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
    if (child.type === DialogBody || child.props["data-slot"] === "dialog-body") {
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
    if (child.props.children !== undefined && containsDialogBody(child.props.children)) {
      found = true
    }
  })
  return found
}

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

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        data-size={size}
        data-layout={layout}
        className={cn(
          "group/dialog-content fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-popup-line bg-popover bg-clip-border text-sm text-popover-foreground shadow-popup transition-[opacity,scale,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-hidden data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:duration-120",
          hasCustomLayout
            ? "grid gap-4 overflow-y-auto overscroll-contain p-(--overlay-px)"
            : "flex flex-col gap-0 overflow-clip p-0",
          DIALOG_SIZE[size],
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
            className="grid min-h-0 flex-auto grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) scroll-pt-20 scroll-pb-16 outline-none *:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)] [&:not(:has([data-slot=dialog-footer]))]:pb-4 [&:not(:has([data-slot=dialog-header]:not(.sr-only)))]:pt-4 [scrollbar-color:var(--scrollbar)_transparent] [scrollbar-width:thin] hover:[scrollbar-color:var(--scrollbar-hover)_transparent]"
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
                className={cn(
                  "absolute top-3 right-3 z-20 text-muted-foreground hover:text-foreground",
                  hasCustomLayout && !isZeroPadCustom && "top-3.5"
                )}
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
  const srOnly = typeof className === "string" && /\bsr-only\b/.test(className)
  return (
    <div
      data-slot="dialog-header"
      // Local edit: symmetric py-3.5 header matching Sheet/Drawer; pr-12 (or
      // pr-8 inside a padded custom popup) applies only when a top-right close
      // button is rendered directly inside DialogContent.
      className={cn(
        !srOnly &&
          "flex min-w-0 flex-col gap-1 bg-popover group-data-[layout=3-zone]/dialog-content:shrink-0 group-data-[layout=3-zone]/dialog-content:border-b group-data-[layout=3-zone]/dialog-content:border-border group-data-[layout=3-zone]/dialog-content:px-(--overlay-px) group-data-[layout=3-zone]/dialog-content:py-3.5 group-data-[layout=3-zone]/dialog-content:group-has-[>[data-slot=dialog-close]]/dialog-content:pr-12 group-data-[layout=scroll]/dialog-content:sticky group-data-[layout=scroll]/dialog-content:top-0 group-data-[layout=scroll]/dialog-content:z-10 group-data-[layout=scroll]/dialog-content:-mx-(--overlay-px) group-data-[layout=scroll]/dialog-content:border-b group-data-[layout=scroll]/dialog-content:border-border group-data-[layout=scroll]/dialog-content:px-(--overlay-px) group-data-[layout=scroll]/dialog-content:py-3.5 group-data-[layout=scroll]/dialog-content:group-has-[>[data-slot=dialog-close]]/dialog-content:pr-12 group-data-[layout=custom]/dialog-content:pt-0 group-data-[layout=custom]/dialog-content:group-has-[>[data-slot=dialog-close]]/dialog-content:pr-8 group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:border-b group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:border-border group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:px-(--overlay-px) group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:py-3.5 group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:group-has-[>[data-slot=dialog-close]]/dialog-content:pr-12",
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
          ? "grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-(--overlay-px) py-4 scroll-py-2 outline-none *:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)] [scrollbar-color:var(--scrollbar)_transparent] [scrollbar-width:thin] hover:[scrollbar-color:var(--scrollbar-hover)_transparent]"
          : "flex min-h-0 flex-1 flex-col overflow-hidden px-(--overlay-px) py-4",
        className
      )}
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
        // Pinned bottom in 3-zone mode; sticky bottom-0 in legacy scroll mode.
        // Wraps compactly on narrow phones instead of stacking 3 buttons into 161px.
        "flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-overlay-band px-(--overlay-px) py-3 group-data-[layout=3-zone]/dialog-content:shrink-0 group-data-[layout=scroll]/dialog-content:sticky group-data-[layout=scroll]/dialog-content:bottom-0 group-data-[layout=scroll]/dialog-content:z-10 group-data-[layout=scroll]/dialog-content:-mx-(--overlay-px) group-data-[layout=custom]/dialog-content:-mx-(--overlay-px) group-data-[layout=custom]/dialog-content:-mb-(--overlay-px) group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:mx-0 group-data-[layout=custom]/dialog-content:group-[.p-0]/dialog-content:mb-0 sm:flex-row sm:justify-end pointer-coarse:[&_[data-slot=button]]:h-10 pointer-coarse:[&_[data-slot=button]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4 pointer-coarse:[&_[data-slot=dialog-close]]:h-10 pointer-coarse:[&_[data-slot=dialog-close]:not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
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
}
