"use client"

import * as React from "react"
import { ViewTransition } from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"

import { useInSidebarSurface } from "@/components/ui/sidebar-surface"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { deferEscapeToTooltip, onDismissShellOverlays } from "@/lib/shortcuts"

const PopoverDismissContext = React.createContext<{
  suppressFinalFocus: boolean
  dismiss: (options?: { suppressFinalFocus?: boolean }) => void
} | null>(null)

function Popover({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  actionsRef,
  ...props
}: PopoverPrimitive.Root.Props) {
  const internalActionsRef = React.useRef<PopoverPrimitive.Root.Actions | null>(
    null
  )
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

  const dismiss = React.useCallback(
    (options?: { suppressFinalFocus?: boolean }) => {
      if (!openRef.current) return
      setSuppressFinalFocus(options?.suppressFinalFocus ?? true)
      resolvedActionsRef.current?.close()
    },
    [resolvedActionsRef]
  )

  React.useEffect(() => onDismissShellOverlays(() => dismiss()), [dismiss])

  const handleOpenChange: PopoverPrimitive.Root.Props["onOpenChange"] = (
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

  const handleOpenChangeComplete: PopoverPrimitive.Root.Props["onOpenChangeComplete"] =
    (nextOpen) => {
      if (!nextOpen) setSuppressFinalFocus(false)
      onOpenChangeComplete?.(nextOpen)
    }

  const dismissCtx = React.useMemo(
    () => ({ suppressFinalFocus, dismiss }),
    [suppressFinalFocus, dismiss]
  )

  return (
    <PopoverDismissContext value={dismissCtx}>
      <PopoverPrimitive.Root
        data-slot="popover"
        open={open}
        defaultOpen={defaultOpen}
        actionsRef={resolvedActionsRef}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        {...props}
      />
    </PopoverDismissContext>
  )
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

const DEFAULT_COLLISION_AVOIDANCE: PopoverPrimitive.Positioner.Props["collisionAvoidance"] =
  {
    side: "flip",
    align: "shift",
  }

type FrozenPosition = {
  position: string
  top: string
  left: string
  transform: string
}

/**
 * Freezes the Positioner's last open coordinates the moment `open` flips false.
 * Floating UI's `autoUpdate` stays live during the 150ms exit fade, so without
 * this a trigger that widens or wraps on commit (e.g. DateRangeField on Overview
 * or FilterBar pills) teleports the fading popup sideways mid-close.
 */
function FrozenOnClosePositioner({
  open,
  style,
  ref,
  ...props
}: React.ComponentProps<"div"> & { open: boolean }) {
  const nodeRef = React.useRef<HTMLDivElement | null>(null)
  const lastOpenRef = React.useRef<FrozenPosition | null>(null)

  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )

  React.useLayoutEffect(() => {
    const el = nodeRef.current
    if (!el) return
    if (open && el.style.transform) {
      lastOpenRef.current = {
        position: el.style.position,
        top: el.style.top,
        left: el.style.left,
        transform: el.style.transform,
      }
    } else if (!open && lastOpenRef.current) {
      el.style.position = lastOpenRef.current.position
      el.style.top = lastOpenRef.current.top
      el.style.left = lastOpenRef.current.left
      el.style.transform = lastOpenRef.current.transform
    }
  }, [open, style?.position, style?.top, style?.left, style?.transform])

  return <div ref={setRef} {...props} style={style} />
}

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 6,
  anchor,
  collisionPadding = 8,
  sticky = true,
  collisionAvoidance = DEFAULT_COLLISION_AVOIDANCE,
  finalFocus,
  onClick,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    | "align"
    | "alignOffset"
    | "anchor"
    | "side"
    | "sideOffset"
    | "collisionPadding"
    | "sticky"
    | "collisionAvoidance"
  >) {
  const dismissCtx = React.useContext(PopoverDismissContext)
  // Pass `finalFocus` through unmodified when not suppressing so Base UI's
  // FloatingFocusManager keeps `hasExplicitReturnFocus = false` and respects
  // focus that already moved to another control or popup on close.
  const resolvedFinalFocus = dismissCtx?.suppressFinalFocus ? false : finalFocus
  const handleClick: PopoverPrimitive.Popup.Props["onClick"] = (event) => {
    const preventedBefore = event.defaultPrevented
    onClick?.(event)
    // Next.js <Link> calls event.preventDefault() during normal client-side
    // navigation before bubbling here, so only bail out when PopoverContent's
    // own onClick handler newly prevents the event.
    if (
      (!preventedBefore && event.defaultPrevented) ||
      !dismissCtx ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    const link = target.closest<HTMLAnchorElement>("a[href]")
    const href = link?.getAttribute("href")
    if (
      !link ||
      !href ||
      href.startsWith("#") ||
      link.target === "_blank" ||
      link.hasAttribute("download")
    ) {
      return
    }
    let samePathname = false
    if (typeof window !== "undefined") {
      try {
        const dest = new URL(href, window.location.href)
        const normalize = (p: string) =>
          p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p
        samePathname =
          dest.origin === window.location.origin &&
          normalize(dest.pathname) === normalize(window.location.pathname)
      } catch {
        samePathname = false
      }
    }
    dismissCtx.dismiss({ suppressFinalFocus: !samePathname })
  }
  const inSidebar = useInSidebarSurface()
  return (
    <ViewTransition default="none">
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          align={align}
          alignOffset={alignOffset}
          anchor={anchor}
          side={side}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          sticky={sticky}
          collisionAvoidance={collisionAvoidance}
          data-sidebar-surface={inSidebar ? "" : undefined}
          className="isolate z-60"
          render={(positionerProps, state) => (
            <FrozenOnClosePositioner {...positionerProps} open={state.open} />
          )}
        >
          <PopoverPrimitive.Popup
            data-slot="popover-content"
            finalFocus={resolvedFinalFocus}
            onClick={handleClick}
            className={cn(
              "z-60 flex max-h-(--available-height) w-72 max-w-[calc(100vw-2rem)] origin-(--transform-origin) flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-popup-line bg-popover bg-clip-border p-(--popover-pad) text-sm text-popover-foreground shadow-popup transition-[opacity,translate,scale] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)] outline-hidden data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-95 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1.5 data-[side=bottom]:data-ending-style:-translate-y-1.5 data-[side=top]:data-starting-style:translate-y-1.5 data-[side=top]:data-ending-style:translate-y-1.5 data-[side=left]:data-starting-style:translate-x-1.5 data-[side=left]:data-ending-style:translate-x-1.5 data-[side=right]:data-starting-style:-translate-x-1.5 data-[side=right]:data-ending-style:-translate-x-1.5",
              className
            )}
            {...props}
          />
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </ViewTransition>
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-heading font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn(
        "text-sm leading-5 text-pretty text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
