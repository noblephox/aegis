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
              "relative z-80 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md border border-tooltip-edge bg-tooltip bg-clip-border px-3 py-1.5 text-xs text-tooltip-fg shadow-tooltip outline-hidden transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-instant:transition-none data-instant:duration-0 has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-starting-style:opacity-0 data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-100 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=left]:data-ending-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=right]:data-ending-style:-translate-x-1 ltr:data-[side=inline-start]:data-starting-style:translate-x-1 ltr:data-[side=inline-start]:data-ending-style:translate-x-1 rtl:data-[side=inline-start]:data-starting-style:-translate-x-1 rtl:data-[side=inline-start]:data-ending-style:-translate-x-1 ltr:data-[side=inline-end]:data-starting-style:-translate-x-1 ltr:data-[side=inline-end]:data-ending-style:-translate-x-1 rtl:data-[side=inline-end]:data-starting-style:translate-x-1 rtl:data-[side=inline-end]:data-ending-style:translate-x-1",
              className
            )}
            {...props}
          >
            {children}
            <TooltipPrimitive.Arrow className="pointer-events-none z-50 flex items-center justify-center data-[side=bottom]:-top-[7px] data-[side=bottom]:h-[7px] data-[side=bottom]:w-[12px] data-[side=bottom]:[&>svg]:rotate-180 data-[side=inline-end]:-start-[7px] data-[side=inline-end]:h-[12px] data-[side=inline-end]:w-[7px] ltr:data-[side=inline-end]:[&>svg]:rotate-90 rtl:data-[side=inline-end]:[&>svg]:-rotate-90 data-[side=inline-start]:-end-[7px] data-[side=inline-start]:h-[12px] data-[side=inline-start]:w-[7px] ltr:data-[side=inline-start]:[&>svg]:-rotate-90 rtl:data-[side=inline-start]:[&>svg]:rotate-90 data-[side=left]:-right-[7px] data-[side=left]:h-[12px] data-[side=left]:w-[7px] data-[side=left]:[&>svg]:-rotate-90 data-[side=right]:-left-[7px] data-[side=right]:h-[12px] data-[side=right]:w-[7px] data-[side=right]:[&>svg]:rotate-90 data-[side=top]:-bottom-[7px] data-[side=top]:h-[7px] data-[side=top]:w-[12px]">
              <svg
                width="12"
                height="7"
                viewBox="0 0 12 7"
                fill="none"
                aria-hidden
                className="block shrink-0 overflow-visible"
              >
                <path
                  d="M0.5 0H11.5L6 5.5L0.5 0Z"
                  fill="var(--tooltip)"
                />
                <path
                  d="M0 0.5H0.75L6 5.75L11.25 0.5H12"
                  stroke="var(--tooltip-edge)"
                  strokeWidth="1"
                />
              </svg>
            </TooltipPrimitive.Arrow>
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </ViewTransition>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
