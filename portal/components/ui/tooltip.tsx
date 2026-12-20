"use client"

import * as React from "react"
import { ViewTransition } from "react"

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { cn } from "cn"

import { useInSidebarSurface } from "@/components/ui/sidebar-surface"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

function TooltipProvider({
  delay = 300,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delay={delay}
      {...props}
    />
  )
}

function Tooltip({
  disabled,
  onOpenChange,
  ...props
}: TooltipPrimitive.Root.Props) {
  const suppressFocusUntilRef = React.useRef(0)

  useIsomorphicLayoutEffect(() => {
    if (!disabled) return
    return () => {
      // Paired overlays (e.g. Popover on the same trigger) disable their outer
      // Tooltip while open; ignore the immediate focus-return open when the
      // overlay closes via Escape.
      suppressFocusUntilRef.current = Date.now() + 250
    }
  }, [disabled])

  const handleOpenChange: TooltipPrimitive.Root.Props["onOpenChange"] = (
    nextOpen,
    eventDetails
  ) => {
    if (
      nextOpen &&
      eventDetails.reason === "trigger-focus" &&
      Date.now() < suppressFocusUntilRef.current
    ) {
      eventDetails.cancel()
      return
    }
    onOpenChange?.(nextOpen, eventDetails)
  }

  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      disabled={disabled}
      onOpenChange={handleOpenChange}
      {...props}
    />
  )
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  const inSidebar = useInSidebarSurface()
  return (
    <ViewTransition default="none">
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
          data-sidebar-surface={inSidebar ? "" : undefined}
          className="isolate z-80"
        >
          <TooltipPrimitive.Popup
            data-slot="tooltip-content"
            className={cn(
              "z-80 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md border border-tooltip-edge bg-tooltip bg-clip-border px-3 py-1.5 text-xs text-tooltip-fg shadow-popup outline-hidden transition-[opacity,translate,scale] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-instant:transition-none data-instant:duration-0 has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:scale-95 data-ending-style:opacity-0 data-ending-style:duration-100 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=left]:data-ending-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=right]:data-ending-style:-translate-x-1 ltr:data-[side=inline-start]:data-starting-style:translate-x-1 ltr:data-[side=inline-start]:data-ending-style:translate-x-1 rtl:data-[side=inline-start]:data-starting-style:-translate-x-1 rtl:data-[side=inline-start]:data-ending-style:-translate-x-1 ltr:data-[side=inline-end]:data-starting-style:-translate-x-1 ltr:data-[side=inline-end]:data-ending-style:-translate-x-1 rtl:data-[side=inline-end]:data-starting-style:translate-x-1 rtl:data-[side=inline-end]:data-ending-style:translate-x-1",
              className
            )}
            {...props}
          >
            {children}
            <TooltipPrimitive.Arrow className="z-50 size-2 rotate-45 border-tooltip-edge bg-tooltip bg-clip-border data-[side=bottom]:-top-[4.5px] data-[side=bottom]:border-t data-[side=bottom]:border-l data-[side=inline-end]:-start-[4.5px] ltr:data-[side=inline-end]:border-b ltr:data-[side=inline-end]:border-l rtl:data-[side=inline-end]:border-t rtl:data-[side=inline-end]:border-r data-[side=inline-start]:-end-[4.5px] ltr:data-[side=inline-start]:border-t ltr:data-[side=inline-start]:border-r rtl:data-[side=inline-start]:border-b rtl:data-[side=inline-start]:border-l data-[side=left]:-right-[4.5px] data-[side=left]:border-t data-[side=left]:border-r data-[side=right]:-left-[4.5px] data-[side=right]:border-b data-[side=right]:border-l data-[side=top]:-bottom-[4.5px] data-[side=top]:border-r data-[side=top]:border-b" />
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </ViewTransition>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
