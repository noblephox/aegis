"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// Local edit: the segmented look lives here (the bottom layer); kit/segmented reuses it.
// Where the track scrolls, the edge with more behind it fades (from the first
// paint, and only in browsers that can tell there is more).
export const SEGMENTED_TRACK =
  "isolate supports-[animation-timeline:scroll()]:scroll-fade-x [--scroll-fade-reveal:--spacing(6)] [--scroll-fade-size:--spacing(4)] inline-flex h-8 w-fit max-w-full shrink-0 scroll-px-0.5 items-center gap-0.5 overflow-x-auto rounded-lg bg-segment-track p-0.5 text-muted-foreground no-scrollbar pointer-coarse:h-10 in-data-[slot=field]:max-sm:h-10 in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base"

// 28px items, 2px inside the 32px track. Touch: a 36px item gets a 40px
// hit area (`touch-hit`), as tall as the track; `min-w-10` stops narrow items
// from overlapping horizontally on coarse pointers.
export const SEGMENTED_ITEM =
  "touch-hit relative inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-100 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) pointer-coarse:h-9 pointer-coarse:min-w-10 in-data-[slot=field]:max-sm:h-9 in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

/** The fill of the selected item: flat, no shadow or border. */
export const SEGMENTED_PILL = "rounded-md bg-segment-pill"
export const SEGMENTED_SELECTED = `${SEGMENTED_PILL} text-foreground`
/** Not selected: hover only brightens the text; only the selected item has a fill. */
export const SEGMENTED_IDLE =
  "not-disabled:not-aria-disabled:hover:text-foreground"

/*
 * Tabs are the segmented look above: a muted track, 32px tall, items 28px
 * and 2px inside it. Only the selected tab has a fill (flat, the page
 * colour); hover only brightens the text. Switching is a colour fade, no
 * sliding pill, so the first paint needs no hand-off and never flashes.
 */

/*
 * The strip belongs to what it switches: it stands 8px above it, the gap a
 * filter row has to its table, and filters of the views go between the two
 * (children of Tabs), in the same tight group. Don't widen the gap on a
 * screen. Tabs never stand in the page header.
 */
function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "group/tabs flex min-w-0 gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

/*
 * ONE tab style app-wide (docs/DESIGN_GUIDELINES.md §7 Shell and navigation):
 * the segmented track above. `variant="line"` is kept only so old call sites compile; it
 * renders the same track. The strip scrolls sideways without a scrollbar when
 * it can't fit, and fades at the edge with more.
 */
const tabsListVariants = cva(
  [
    "group/tabs-list",
    SEGMENTED_TRACK,
    "min-w-0 group-data-vertical/tabs:h-fit group-data-vertical/tabs:w-auto group-data-vertical/tabs:flex-col group-data-vertical/tabs:pointer-coarse:h-fit group-data-vertical/tabs:in-data-[slot=field]:max-sm:h-fit",
  ].join(" "),
  {
    variants: {
      variant: {
        default: "",
        /** @deprecated Same as default: one tab style. */
        line: "",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function TabsList({
  className,
  variant = "default",
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  onFocus,
  onClick,
  ...props
}: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      onFocus={(event) => {
        onFocus?.(event)
        event.currentTarget.scrollIntoView?.({
          inline: "nearest",
          block: "nearest",
        })
      }}
      onClick={(event) => {
        onClick?.(event)
        event.currentTarget.scrollIntoView?.({
          inline: "nearest",
          block: "nearest",
        })
      }}
      className={cn(
        SEGMENTED_ITEM,
        SEGMENTED_IDLE,
        // = SEGMENTED_SELECTED on the active tab (literal, so Tailwind sees it).
        "data-active:bg-segment-pill data-active:text-foreground",
        "group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-vertical/tabs:pointer-coarse:h-10 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "min-w-0 flex-1 rounded-xl text-sm transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-3 focus-visible:ring-halo data-ending-style:hidden data-starting-style:opacity-0",
        className
      )}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
