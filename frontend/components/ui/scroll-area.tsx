"use client"

import * as React from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

function ScrollArea({
  className,
  children,
  ...props
}: ScrollAreaPrimitive.Root.Props) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        tabIndex={0}
        className="no-scrollbar size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent data-vertical:w-2.5 data-vertical:border-l data-vertical:border-l-transparent",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-scrollbar transition-colors hover:bg-scrollbar-hover"
      />
    </ScrollAreaPrimitive.Scrollbar>
  )
}

/**
 * Always-visible custom scrollbar wrapper for overflowing dropdowns and
 * popovers (SelectField, MultiSelect, QueryFilters). Hides the OS
 * auto-hiding overlay scrollbar (`no-scrollbar`) and renders a persistent
 * Base UI thumb whenever content overflows vertically, automatically
 * reserving right padding so counts and checkmarks are never covered.
 * The list is eight whole rows tall (32px each, 2px apart), so it never opens
 * on a sliced row; while it scrolls, a row passing an edge fades out there.
 */
function WidgetScroll({
  className,
  viewportClassName,
  viewportRef,
  scrollable,
  children,
}: {
  className?: string
  viewportClassName?: string
  viewportRef?: React.Ref<HTMLDivElement>
  scrollable?: boolean
  children: React.ReactNode
}) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="widget-scroll"
      className={cn("relative flex min-h-0 flex-col", className)}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        tabIndex={-1}
        data-slot="fade-scroll"
        data-scrollable={scrollable ? "true" : undefined}
        style={{ overflowX: "hidden", overflowY: "auto" }}
        className={cn(
          "no-scrollbar max-h-67.5 min-h-0 scroll-area-fade-y [--scroll-fade-size:--spacing(3)] overflow-x-hidden overflow-y-auto overscroll-contain outline-none data-[has-overflow-y]:pr-2.5",
          scrollable && "pr-2.5",
          viewportClassName
        )}
      >
        <ScrollAreaPrimitive.Content className="min-w-0">
          {children}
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

export { ScrollArea, ScrollBar, WidgetScroll }
