"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu"
import { cn } from "cn"
import { ChevronRightIcon, CheckIcon } from "lucide-react"

import { useInSidebarSurface } from "@/components/ui/sidebar-surface"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { deferEscapeToTooltip, onDismissShellOverlays } from "@/lib/shortcuts"

const ContextMenuDismissContext = React.createContext<boolean>(false)

function ContextMenu({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  actionsRef,
  ...props
}: ContextMenuPrimitive.Root.Props) {
  const internalActionsRef =
    React.useRef<ContextMenuPrimitive.Root.Actions | null>(null)
  const resolvedActionsRef = actionsRef ?? internalActionsRef
  const openRef = React.useRef(Boolean(open ?? defaultOpen))
  const [suppressFinalFocus, setSuppressFinalFocus] = React.useState(false)
  const [prevOpen, setPrevOpen] = React.useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setSuppressFinalFocus(false)
  }

  useIsomorphicLayoutEffect(() => {
    if (open !== undefined) {
      openRef.current = Boolean(open)
    }
  }, [open])

  const dismiss = React.useCallback(() => {
    if (!openRef.current) return
    setSuppressFinalFocus(true)
    resolvedActionsRef.current?.close()
  }, [resolvedActionsRef])

  React.useEffect(() => onDismissShellOverlays(() => dismiss()), [dismiss])

  const handleOpenChange: ContextMenuPrimitive.Root.Props["onOpenChange"] = (
    nextOpen,
    eventDetails
  ) => {
    if (deferEscapeToTooltip(nextOpen, eventDetails)) return
    onOpenChange?.(nextOpen, eventDetails)
    if (!eventDetails.isCanceled) {
      openRef.current = nextOpen
      if (nextOpen) setSuppressFinalFocus(false)
    }
  }

  const handleOpenChangeComplete: ContextMenuPrimitive.Root.Props["onOpenChangeComplete"] =
    (nextOpen) => {
      if (!nextOpen) setSuppressFinalFocus(false)
      onOpenChangeComplete?.(nextOpen)
    }

  return (
    <ContextMenuDismissContext value={suppressFinalFocus}>
      <ContextMenuPrimitive.Root
        data-slot="context-menu"
        open={open}
        defaultOpen={defaultOpen}
        actionsRef={resolvedActionsRef}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        {...props}
      />
    </ContextMenuDismissContext>
  )
}

function ContextMenuPortal({ ...props }: ContextMenuPrimitive.Portal.Props) {
  // Local edit: opt out of root ViewTransition while portaled (matches DropdownMenu).
  return (
    <ViewTransition default="none">
      <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />
    </ViewTransition>
  )
}

function ContextMenuTrigger({
  className,
  ...props
}: ContextMenuPrimitive.Trigger.Props) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("select-none", className)}
      {...props}
    />
  )
}

function ContextMenuContent({
  className,
  align = "start",
  alignOffset = 4,
  side = "right",
  sideOffset = 0,
  collisionPadding = 8,
  finalFocus,
  ...props
}: ContextMenuPrimitive.Popup.Props &
  Pick<
    ContextMenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "collisionPadding"
  >) {
  const suppressFinalFocus = React.useContext(ContextMenuDismissContext)
  const resolvedFinalFocus = suppressFinalFocus ? false : finalFocus
  const inSidebar = useInSidebarSurface()
  return (
    <ContextMenuPortal>
      <ContextMenuPrimitive.Positioner
        className="isolate z-60 outline-hidden"
        data-sidebar-surface={inSidebar ? "" : undefined}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          finalFocus={resolvedFinalFocus}
          // Local edit: Base UI transition + shadow-popup + pointer-events-none on exit.
          className={cn(
            "z-60 flex max-h-(--available-height) w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-36 origin-(--transform-origin) flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-popup-line bg-popover bg-clip-border p-1 text-popover-foreground shadow-popup transition-[opacity,translate,scale] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)] outline-hidden data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-95 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1.5 data-[side=bottom]:data-ending-style:-translate-y-1.5 data-[side=top]:data-starting-style:translate-y-1.5 data-[side=top]:data-ending-style:translate-y-1.5 data-[side=left]:data-starting-style:translate-x-1.5 data-[side=left]:data-ending-style:translate-x-1.5 data-[side=right]:data-starting-style:-translate-x-1.5 data-[side=right]:data-ending-style:-translate-x-1.5",
            className
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPortal>
  )
}

function ContextMenuGroup({
  className,
  ...props
}: ContextMenuPrimitive.Group.Props) {
  return (
    <ContextMenuPrimitive.Group
      data-slot="context-menu-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  )
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: ContextMenuPrimitive.GroupLabel.Props & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.GroupLabel
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(
        "px-2 py-1.5 text-xs font-medium text-muted-foreground data-inset:pl-8",
        className
      )}
      {...props}
    />
  )
}

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: ContextMenuPrimitive.Item.Props & {
  inset?: boolean
  variant?: "default" | "destructive"
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      // Local edit: min-h-8 + WCAG AA danger-fg/danger-bg matching DropdownMenuItem.
      className={cn(
        "group/context-menu-item relative flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-8 data-[variant=destructive]:text-danger-fg data-[variant=destructive]:focus:bg-danger-bg data-[variant=destructive]:focus:text-danger-fg data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 not-data-[variant=destructive]:[&_svg:not([class*='text-'])]:text-muted-foreground not-data-[variant=destructive]:focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-[variant=destructive]:*:[svg]:text-danger-fg",
        className
      )}
      {...props}
    />
  )
}

function ContextMenuSub({ ...props }: ContextMenuPrimitive.SubmenuRoot.Props) {
  return (
    <ContextMenuPrimitive.SubmenuRoot data-slot="context-menu-sub" {...props} />
  )
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: ContextMenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-8 data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-popup-open:[&_svg:not([class*='text-'])]:text-accent-foreground data-open:[&_svg:not([class*='text-'])]:text-accent-foreground",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextMenuPrimitive.SubmenuTrigger>
  )
}

function ContextMenuSubContent({
  align = "start",
  alignOffset = -4,
  side = "right",
  sideOffset = 4,
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuContent>) {
  return (
    <ContextMenuContent
      data-slot="context-menu-sub-content"
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={className}
      {...props}
    />
  )
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  look = "tick",
  ...props
}: ContextMenuPrimitive.CheckboxItem.Props & {
  inset?: boolean
  /** Local edit: `"box"` draws a checkbox, for a list where most are on. */
  look?: "tick" | "box"
}) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "group/checkbox-item relative flex min-h-8 cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        look === "tick" &&
          "focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-checked:text-accent-foreground",
        className
      )}
      checked={checked}
      {...props}
    >
      <span
        className={cn(
          "pointer-events-none absolute left-2 flex size-4 items-center justify-center",
          look === "box" &&
            "rounded-(--radius-checkbox) border border-box-line text-primary-foreground transition-[color,background-color,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-checked/checkbox-item:border-transparent group-data-checked/checkbox-item:bg-primary not-group-data-checked/checkbox-item:bg-control not-group-data-checked/checkbox-item:group-data-disabled/checkbox-item:bg-transparent"
        )}
        data-slot="context-menu-checkbox-item-indicator"
      >
        <ContextMenuPrimitive.CheckboxItemIndicator
          keepMounted={look === "box"}
        >
          <CheckIcon
            className={cn(
              "size-3.5",
              look === "box" &&
                "scale-50 opacity-0 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-checked/checkbox-item:scale-100 group-data-checked/checkbox-item:opacity-100"
            )}
          />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  )
}

function ContextMenuRadioGroup({
  className,
  ...props
}: ContextMenuPrimitive.RadioGroup.Props) {
  return (
    <ContextMenuPrimitive.RadioGroup
      data-slot="context-menu-radio-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  )
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: ContextMenuPrimitive.RadioItem.Props & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex min-h-8 cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-checked:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute left-2 flex size-4 items-center justify-center"
        data-slot="context-menu-radio-item-indicator"
      >
        <ContextMenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-3.5" />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  )
}

function ContextMenuSeparator({
  className,
  ...props
}: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function ContextMenuShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(
        "ml-auto shrink-0 pl-3 text-xs tracking-normal text-muted-foreground tabular-nums group-focus/context-menu-item:text-accent-foreground group-data-[variant=destructive]/context-menu-item:text-danger-fg group-focus/context-menu-item:group-data-[variant=destructive]/context-menu-item:text-danger-fg",
        className
      )}
      {...props}
    />
  )
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
}
