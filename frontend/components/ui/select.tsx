"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"
import { ChevronDownIcon, CheckIcon, ChevronUpIcon } from "lucide-react"

import { useInSidebarSurface } from "@/components/ui/sidebar-surface"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { deferEscapeToTooltip, onDismissShellOverlays } from "@/lib/shortcuts"
import { TOUCH_SELECT } from "@/lib/touch-field"

/** Opens the select from its trigger (closed-trigger typeahead, below). */
const SelectOpenContext = React.createContext<{
  openFromKey:
    | ((key: string, event: KeyboardEvent, trigger: Element) => void)
    | null
  pendingKeyRef: React.RefObject<string | null>
  suppressFinalFocus: boolean
  open: boolean
} | null>(null)

/**
 * Base UI's Root, with its open state kept here (unless the caller controls
 * `open`), so the trigger can open the popup for a typed letter instead of
 * Base UI's closed-trigger typeahead, which changes the value unseen.
 */
function Select<Value, Multiple extends boolean | undefined = false>({
  open: openProp,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  actionsRef,
  ...props
}: SelectPrimitive.Root.Props<Value, Multiple>) {
  const [inner, setInner] = React.useState(defaultOpen ?? false)
  const controlled = openProp !== undefined
  const isOpen = controlled ? Boolean(openProp) : inner
  const internalActionsRef =
    React.useRef<SelectPrimitive.Root.Actions | null>(null)
  const resolvedActionsRef = actionsRef ?? internalActionsRef
  const openRef = React.useRef(isOpen)
  const [suppressFinalFocus, setSuppressFinalFocus] = React.useState(false)
  const [prevOpen, setPrevOpen] = React.useState(isOpen)
  if (isOpen !== prevOpen) {
    setPrevOpen(isOpen)
    if (isOpen) setSuppressFinalFocus(false)
  }
  const pendingKeyRef = React.useRef<string | null>(null)

  useIsomorphicLayoutEffect(() => {
    openRef.current = isOpen
  }, [isOpen])

  const dismiss = React.useCallback(() => {
    if (!openRef.current) return
    setSuppressFinalFocus(true)
    resolvedActionsRef.current?.close()
  }, [resolvedActionsRef])

  React.useEffect(() => onDismissShellOverlays(() => dismiss()), [dismiss])

  const handleOpenChange = React.useCallback(
    (next: boolean, details: SelectPrimitive.Root.OpenChangeEventDetails) => {
      if (deferEscapeToTooltip(next, details)) return
      if (!next) pendingKeyRef.current = null
      onOpenChange?.(next, details)
      if (!details.isCanceled) {
        if (!controlled) setInner(next)
        openRef.current = next
        if (next) setSuppressFinalFocus(false)
      }
    },
    [controlled, onOpenChange]
  )

  const handleOpenChangeComplete = React.useCallback(
    (next: boolean) => {
      if (!next) setSuppressFinalFocus(false)
      onOpenChangeComplete?.(next)
    },
    [onOpenChangeComplete]
  )

  const openFromKey = React.useCallback(
    (key: string, nativeEvent: KeyboardEvent, trigger: Element) => {
      let canceled = false
      let propagationAllowed = false
      const details: SelectPrimitive.Root.OpenChangeEventDetails = {
        reason: "trigger-press",
        event: nativeEvent,
        trigger,
        cancel() {
          canceled = true
        },
        allowPropagation() {
          propagationAllowed = true
        },
        get isCanceled() {
          return canceled
        },
        get isPropagationAllowed() {
          return propagationAllowed
        },
        preventUnmountOnClose() {},
      }
      pendingKeyRef.current = key
      handleOpenChange(true, details)
      if (details.isCanceled) {
        pendingKeyRef.current = null
      }
    },
    [handleOpenChange]
  )
  const ctx = React.useMemo(
    () => ({
      openFromKey: controlled && !onOpenChange ? null : openFromKey,
      pendingKeyRef,
      suppressFinalFocus,
      open: isOpen,
    }),
    [controlled, onOpenChange, openFromKey, suppressFinalFocus, isOpen]
  )
  return (
    <SelectOpenContext value={ctx}>
      <SelectPrimitive.Root<Value, Multiple>
        {...props}
        actionsRef={resolvedActionsRef}
        open={controlled ? openProp : inner}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
      />
    </SelectOpenContext>
  )
}

function SelectGroup({ className, ...props }: SelectPrimitive.Group.Props) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("grid gap-0.5 scroll-my-1", className)}
      {...props}
    />
  )
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("flex flex-1 text-left", className)}
      {...props}
    />
  )
}

function SelectTrigger({
  className,
  size = "default",
  children,
  onKeyDown,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: "sm" | "default"
}) {
  const openFromKey = React.useContext(SelectOpenContext)?.openFromKey ?? null
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        // ↓ / ↑ / Enter / Space open it (Base UI). A letter on a closed
        // select opens it too, instead of picking a value unseen; the
        // open list's own typeahead then takes the letters.
        const closed =
          event.currentTarget.getAttribute("aria-expanded") !== "true"
        if (
          closed &&
          openFromKey &&
          event.key.length === 1 &&
          event.key !== " " &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey
        ) {
          event.preventBaseUIHandler()
          event.preventDefault()
          openFromKey(event.key, event.nativeEvent, event.currentTarget)
        }
      }}
      className={cn(
        "group/select-trigger touch-hit relative flex w-fit cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-input bg-control bg-clip-padding py-0 pr-2 pl-2.5 text-sm whitespace-nowrap shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-expanded:text-foreground aria-invalid:border-danger-line data-placeholder:text-placeholder data-popup-open:text-foreground data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 not-disabled:not-data-disabled:not-aria-disabled:hover:bg-control-hover not-disabled:not-data-disabled:not-aria-disabled:aria-expanded:bg-control-hover not-disabled:not-data-disabled:not-aria-disabled:data-popup-open:bg-control-hover [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[size=sm]:[&_svg:not([class*='size-'])]:size-3.5",
        TOUCH_SELECT, // Local edit: 40px / 16px in a Field on touch.
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        render={
          <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground transition-[color,rotate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[size=sm]/select-trigger:size-3.5 group-not-disabled/select-trigger:group-not-data-disabled/select-trigger:group-not-aria-disabled/select-trigger:group-hover/select-trigger:text-foreground group-not-disabled/select-trigger:group-not-data-disabled/select-trigger:group-not-aria-disabled/select-trigger:group-aria-expanded/select-trigger:text-foreground group-not-disabled/select-trigger:group-not-data-disabled/select-trigger:group-not-aria-disabled/select-trigger:group-data-popup-open/select-trigger:text-foreground group-aria-expanded/select-trigger:rotate-180 group-data-popup-open/select-trigger:rotate-180" />
        }
      />
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  alignItemWithTrigger = false,
  collisionPadding,
  finalFocus,
  ref,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    | "align"
    | "alignOffset"
    | "side"
    | "sideOffset"
    | "alignItemWithTrigger"
    | "collisionPadding"
  >) {
  const openCtx = React.useContext(SelectOpenContext)
  const resolvedFinalFocus = openCtx?.suppressFinalFocus ? false : finalFocus
  const popupRef = React.useRef<HTMLDivElement>(null)
  const setPopupRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      popupRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  React.useEffect(() => {
    if (!openCtx?.open || !openCtx.pendingKeyRef.current) return
    const raf = window.requestAnimationFrame(() => {
      const key = openCtx.pendingKeyRef.current
      if (!key) return
      openCtx.pendingKeyRef.current = null
      const popup = popupRef.current
      if (!popup) return
      const target =
        document.activeElement instanceof HTMLElement &&
        popup.contains(document.activeElement)
          ? document.activeElement
          : popup
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      )
    })
    return () => window.cancelAnimationFrame(raf)
  }, [openCtx])
  const inSidebar = useInSidebarSurface()
  return (
    <ViewTransition default="none">
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner
          side={side}
          sideOffset={sideOffset}
          align={align}
          alignOffset={alignOffset}
          alignItemWithTrigger={alignItemWithTrigger}
          collisionPadding={collisionPadding}
          data-sidebar-surface={inSidebar ? "" : undefined}
          className="isolate z-60"
        >
          <SelectPrimitive.Popup
            ref={setPopupRef}
            data-slot="select-content"
            data-align-trigger={alignItemWithTrigger}
            finalFocus={resolvedFinalFocus}
            className={cn(
              "relative isolate z-60 flex max-h-[min(var(--available-height),20rem)] w-(--anchor-width) min-w-36 origin-(--transform-origin) flex-col overflow-clip rounded-lg border border-popup-line bg-popover bg-clip-border p-0 text-popover-foreground shadow-popup outline-hidden transition-[opacity,translate,scale] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)] data-[align-trigger=true]:transition-none data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-95 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1.5 data-[side=bottom]:data-ending-style:-translate-y-1.5 data-[side=top]:data-starting-style:translate-y-1.5 data-[side=top]:data-ending-style:translate-y-1.5 data-[side=left]:data-starting-style:translate-x-1.5 data-[side=left]:data-ending-style:translate-x-1.5 data-[side=right]:data-starting-style:-translate-x-1.5 data-[side=right]:data-ending-style:-translate-x-1.5",
              className
            )}
            {...props}
          >
            <SelectScrollUpButton />
            <SelectPrimitive.List className="grid min-h-0 flex-1 gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain p-1">
              {children}
            </SelectPrimitive.List>
            <SelectScrollDownButton />
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </ViewTransition>
  )
}

function SelectLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn(
        "px-2 py-1.5 text-xs font-medium text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "group/select-item relative flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm leading-5 outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:[&_svg:not([class*='text-'])]:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:[&_svg:not([class*='text-'])]:text-accent-foreground data-[selected]:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-(--disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="min-w-0 flex-1 truncate has-[>svg]:flex has-[>svg]:items-center has-[>svg]:gap-2">
        {children}
      </SelectPrimitive.ItemText>
      <span className="ml-auto flex size-3.5 shrink-0 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="pointer-events-none size-3.5 text-foreground" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        "inset-x-0 top-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronUpIcon />
    </SelectPrimitive.ScrollUpArrow>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        "inset-x-0 bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronDownIcon />
    </SelectPrimitive.ScrollDownArrow>
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
