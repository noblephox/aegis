"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { Combobox as ComboboxPrimitive } from "@base-ui/react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { useInSidebarSurface } from "@/components/ui/sidebar-surface"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { deferEscapeToTooltip, onDismissShellOverlays } from "@/lib/shortcuts"
import { ChevronDownIcon, XIcon, CheckIcon } from "lucide-react"

import { TOUCH_FIELD } from "@/lib/touch-field"

const ComboboxDismissContext = React.createContext<boolean>(false)

function Combobox<
  Value,
  Multiple extends boolean | undefined = false,
  Item = Value,
>({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  actionsRef,
  ...props
}: ComboboxPrimitive.Root.Props<Value, Multiple, Item>) {
  const internalActionsRef =
    React.useRef<ComboboxPrimitive.Root.Actions | null>(null)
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

  const handleOpenChange: ComboboxPrimitive.Root.Props<
    Value,
    Multiple,
    Item
  >["onOpenChange"] = (nextOpen, eventDetails) => {
    if (deferEscapeToTooltip(nextOpen, eventDetails)) return
    onOpenChange?.(nextOpen, eventDetails)
    if (!eventDetails.isCanceled) {
      openRef.current = nextOpen
      if (nextOpen) setSuppressFinalFocus(false)
    }
  }

  const handleOpenChangeComplete: ComboboxPrimitive.Root.Props<
    Value,
    Multiple,
    Item
  >["onOpenChangeComplete"] = (nextOpen) => {
    if (!nextOpen) setSuppressFinalFocus(false)
    onOpenChangeComplete?.(nextOpen)
  }

  return (
    <ComboboxDismissContext value={suppressFinalFocus}>
      <ComboboxPrimitive.Root<Value, Multiple, Item>
        open={open}
        defaultOpen={defaultOpen}
        actionsRef={resolvedActionsRef}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        {...props}
      />
    </ComboboxDismissContext>
  )
}

function ComboboxValue({ ...props }: ComboboxPrimitive.Value.Props) {
  return <ComboboxPrimitive.Value data-slot="combobox-value" {...props} />
}

function ComboboxTrigger({
  className,
  children,
  ...props
}: ComboboxPrimitive.Trigger.Props) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cn(
        "group/combobox-trigger [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon className="pointer-events-none size-4 shrink-0 text-current transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-aria-expanded/combobox-trigger:rotate-180 group-data-popup-open/combobox-trigger:rotate-180" />
    </ComboboxPrimitive.Trigger>
  )
}

function ComboboxClear({ className, ...props }: ComboboxPrimitive.Clear.Props) {
  return (
    <ComboboxPrimitive.Clear
      data-slot="combobox-clear"
      className={cn(
        "on-control touch-hit relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-halo disabled:pointer-events-none disabled:opacity-(--disabled-opacity) aria-disabled:pointer-events-none aria-disabled:opacity-(--disabled-opacity) in-data-[slot=field]:max-sm:size-7 in-data-[slot=field]:pointer-coarse:size-7",
        className
      )}
      aria-label="Clear"
      {...props}
    >
      <XIcon className="pointer-events-none size-3.5" aria-hidden />
    </ComboboxPrimitive.Clear>
  )
}

function ComboboxInput({
  className,
  children,
  disabled = false,
  showTrigger = true,
  showClear = false,
  groupRef,
  ...props
}: ComboboxPrimitive.Input.Props & {
  showTrigger?: boolean
  showClear?: boolean
  /** Local edit: the input group (input + chevron), for ComboboxContent's `anchor`. */
  groupRef?: React.Ref<HTMLDivElement>
}) {
  return (
    <InputGroup ref={groupRef} className={cn("w-auto", TOUCH_FIELD, className)}>
      <ComboboxPrimitive.Input
        render={<InputGroupInput disabled={disabled} />}
        {...props}
      />
      <InputGroupAddon
        align="inline-end"
        className="in-data-[slot=field]:max-sm:has-[>button]:pr-[5px] in-data-[slot=field]:pointer-coarse:has-[>button]:pr-[5px]"
      >
        {showTrigger && (
          <ComboboxTrigger
            // The input already opens the list and is the Tab stop; the
            // chevron is a pointer affordance with a name for screen readers.
            aria-label="Show options"
            tabIndex={-1}
            className="on-control touch-hit relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-150 outline-none hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground data-popup-open:bg-hover data-popup-open:text-foreground disabled:pointer-events-none disabled:opacity-(--disabled-opacity) aria-disabled:pointer-events-none aria-disabled:opacity-(--disabled-opacity) group-has-data-[slot=combobox-clear]/input-group:hidden in-data-[slot=field]:max-sm:size-7 in-data-[slot=field]:pointer-coarse:size-7"
            disabled={disabled}
          />
        )}
        {showClear && <ComboboxClear disabled={disabled} />}
      </InputGroupAddon>
      {children}
    </InputGroup>
  )
}

function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  collisionPadding,
  finalFocus,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    | "side"
    | "align"
    | "sideOffset"
    | "alignOffset"
    | "anchor"
    | "collisionPadding"
  >) {
  const suppressFinalFocus = React.useContext(ComboboxDismissContext)
  const resolvedFinalFocus = suppressFinalFocus ? false : finalFocus
  const inSidebar = useInSidebarSurface()
  return (
    <ViewTransition default="none">
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner
          side={side}
          sideOffset={sideOffset}
          align={align}
          alignOffset={alignOffset}
          anchor={anchor}
          collisionPadding={collisionPadding}
          data-sidebar-surface={inSidebar ? "" : undefined}
          className="isolate z-60"
        >
          <ComboboxPrimitive.Popup
            data-slot="combobox-content"
            data-chips={!!anchor}
            finalFocus={resolvedFinalFocus}
            className={cn(
              "group/combobox-content relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) overflow-clip rounded-lg border border-popup-line bg-popover bg-clip-border text-popover-foreground shadow-popup outline-hidden transition-[opacity,translate,scale] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)] *:data-[slot=input-group]:m-1 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:rounded-sm *:data-[slot=input-group]:border-input *:data-[slot=input-group]:bg-control *:data-[slot=input-group]:shadow-none *:data-[slot=input-group]:max-sm:h-10 *:data-[slot=input-group]:pointer-coarse:h-10 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-95 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1.5 data-[side=bottom]:data-ending-style:-translate-y-1.5 data-[side=top]:data-starting-style:translate-y-1.5 data-[side=top]:data-ending-style:translate-y-1.5 data-[side=left]:data-starting-style:translate-x-1.5 data-[side=left]:data-ending-style:translate-x-1.5 data-[side=right]:data-starting-style:-translate-x-1.5 data-[side=right]:data-ending-style:-translate-x-1.5",
              className
            )}
            {...props}
          />
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ViewTransition>
  )
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="widget-scroll"
      className="relative flex min-h-0 flex-col"
    >
      <ScrollAreaPrimitive.Viewport className="no-scrollbar max-h-[min(--spacing(69.5),var(--available-height))] min-h-0 scroll-area-fade-y [--scroll-fade-size:--spacing(3)] overflow-x-hidden overflow-y-auto overscroll-contain outline-hidden group-has-[>:is([data-slot=input-group],[data-slot=combobox-input])]/combobox-content:max-h-[min(--spacing(69.5),calc(var(--available-height)---spacing(9)))] data-[has-overflow-y]:pr-2.5">
        <ScrollAreaPrimitive.Content className="min-w-0">
          <ComboboxPrimitive.List
            data-slot="combobox-list"
            className={cn(
              "grid gap-0.5 scroll-py-1 p-1 data-empty:p-0",
              className
            )}
            {...props}
          />
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        orientation="vertical"
        data-slot="scroll-area-scrollbar"
        className="absolute top-0 right-0 bottom-0 flex w-2 touch-none justify-center py-0.5 select-none"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="scroll-area-thumb"
          className="w-1 rounded-full bg-scrollbar transition-colors hover:bg-scrollbar-hover"
        />
      </ScrollAreaPrimitive.Scrollbar>
    </ScrollAreaPrimitive.Root>
  )
}

function ComboboxItem({
  className,
  children,
  ...props
}: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "group/combobox-item relative flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm leading-5 outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:[&_svg:not([class*='text-'])]:text-accent-foreground data-[selected]:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      <ComboboxPrimitive.ItemIndicator
        render={
          <span className="ml-auto flex shrink-0 items-center justify-center" />
        }
      >
        <CheckIcon className="pointer-events-none size-3.5 text-foreground" />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  )
}

function ComboboxGroup({ className, ...props }: ComboboxPrimitive.Group.Props) {
  return (
    <ComboboxPrimitive.Group
      data-slot="combobox-group"
      className={cn("grid gap-0.5", className)}
      {...props}
    />
  )
}

function ComboboxLabel({
  className,
  ...props
}: ComboboxPrimitive.GroupLabel.Props) {
  return (
    <ComboboxPrimitive.GroupLabel
      data-slot="combobox-label"
      className={cn(
        "px-2 py-1.5 text-xs font-medium text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function ComboboxCollection({ ...props }: ComboboxPrimitive.Collection.Props) {
  return (
    <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />
  )
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn(
        "hidden w-full justify-center px-3 py-5 text-center text-sm leading-5 text-muted-foreground group-data-empty/combobox-content:flex",
        className
      )}
      {...props}
    />
  )
}

function ComboboxSeparator({
  className,
  ...props
}: ComboboxPrimitive.Separator.Props) {
  return (
    <ComboboxPrimitive.Separator
      data-slot="combobox-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function ComboboxChips({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof ComboboxPrimitive.Chips> &
  ComboboxPrimitive.Chips.Props) {
  return (
    <ComboboxPrimitive.Chips
      data-slot="combobox-chips"
      className={cn(
        "flex min-h-8 flex-wrap items-center gap-1 rounded-lg border border-input bg-control bg-clip-padding px-2.5 py-1 text-sm shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:not-has-disabled:not-aria-invalid:not-has-aria-invalid:not-focus-within:border-control-set-line not-aria-invalid:not-has-aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:border-ring not-aria-invalid:not-has-aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-3 not-aria-invalid:not-has-aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-halo has-disabled:cursor-not-allowed has-disabled:opacity-(--disabled-opacity) has-disabled:**:disabled:opacity-100 has-disabled:**:aria-disabled:opacity-100 has-disabled:**:data-[slot=combobox-chip]:opacity-100 aria-invalid:border-danger-line has-aria-invalid:border-danger-line aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-3 aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-danger-ring has-aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-3 has-aria-invalid:has-[:focus-visible:not([data-slot=combobox-chip-remove])]:ring-danger-ring has-data-[slot=combobox-chip]:pl-1.5 has-data-[slot=combobox-chip]:pr-2 max-sm:text-base in-data-[slot=field]:max-sm:min-h-10 pointer-coarse:gap-2 pointer-coarse:py-1.5 pointer-coarse:text-base in-data-[slot=field]:pointer-coarse:min-h-10",
        className
      )}
      {...props}
    />
  )
}

function extractChipText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractChipText).join("")
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractChipText(node.props.children)
  }
  return ""
}

function ComboboxChip({
  className,
  children,
  showRemove = true,
  ...props
}: ComboboxPrimitive.Chip.Props & {
  showRemove?: boolean
}) {
  const chipText = extractChipText(children).trim()
  return (
    <ComboboxPrimitive.Chip
      data-slot="combobox-chip"
      className={cn(
        "flex h-5.5 w-fit max-w-full min-w-0 items-center justify-center gap-1 rounded-full border border-border bg-label bg-clip-border px-2 text-xs leading-4 font-medium whitespace-nowrap text-label-fg has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-(--disabled-opacity) has-disabled:**:disabled:opacity-100 has-data-[slot=combobox-chip-remove]:pr-0.5 pointer-coarse:h-8 pointer-coarse:pl-2.5",
        className
      )}
      {...props}
    >
      <span className="min-w-0 truncate">{children}</span>
      {showRemove && (
        <ComboboxPrimitive.ChipRemove
          className="on-control touch-hit relative -ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 outline-none hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-halo disabled:pointer-events-none disabled:opacity-(--disabled-opacity) aria-disabled:pointer-events-none aria-disabled:opacity-(--disabled-opacity) pointer-coarse:ml-0 pointer-coarse:size-7"
          data-slot="combobox-chip-remove"
          aria-label={chipText ? `Remove ${chipText}` : "Remove"}
        >
          <XIcon className="pointer-events-none size-3 pointer-coarse:size-3.5" />
        </ComboboxPrimitive.ChipRemove>
      )}
    </ComboboxPrimitive.Chip>
  )
}

function ComboboxChipsInput({
  className,
  ...props
}: ComboboxPrimitive.Input.Props) {
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-chip-input"
      className={cn(
        "min-w-16 flex-1 text-ellipsis outline-none placeholder:text-placeholder max-sm:text-base pointer-coarse:text-base",
        className
      )}
      {...props}
    />
  )
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null)
}

export {
  Combobox,
  ComboboxInput,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxGroup,
  ComboboxLabel,
  ComboboxCollection,
  ComboboxEmpty,
  ComboboxSeparator,
  ComboboxChips,
  ComboboxChip,
  ComboboxChipsInput,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
}
