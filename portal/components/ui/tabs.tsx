"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// Local edit: the segmented look lives here (the bottom layer); kit/segmented and
// the theme switcher reuse it. A rail without an outline; the chosen part is
// as high as the rail and is the filter pill beside it: its outline, its corner,
// white in Light, lit in Dark. Where the rail scrolls, it is cut at its edge.
export const SEGMENTED_TRACK =
  "isolate inline-flex h-8 w-fit max-w-full shrink-0 items-center overflow-x-auto rounded-lg bg-segment-track text-muted-foreground no-scrollbar pointer-coarse:h-10 in-data-[slot=field]:max-sm:h-10 in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base"

// As high as the rail, 32px and 40px on touch; `min-w-10` stops narrow items from
// overlapping horizontally on coarse pointers.
export const SEGMENTED_ITEM =
  "touch-hit relative inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-transparent bg-clip-border px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-100 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) pointer-coarse:h-10 pointer-coarse:min-w-10 in-data-[slot=field]:max-sm:h-10 in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

/** The chosen part: an outlined button, lit. */
export const SEGMENTED_PILL =
  "rounded-lg border border-input bg-segment-pill bg-clip-border"
export const SEGMENTED_SELECTED = `${SEGMENTED_PILL} text-foreground`
/** Not selected: hover only brightens the text; only the selected item has a fill. */
export const SEGMENTED_IDLE =
  "not-disabled:not-aria-disabled:hover:text-foreground"

/*
 * Tabs are the segmented look above. Only the selected tab has an outline and a fill; hover
 * only brightens the text. Switching is a colour fade, no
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
 * it can't fit.
 */
const tabsListVariants = cva(
  [
    "group/tabs-list",
    SEGMENTED_TRACK,
    "min-w-0 group-data-vertical/tabs:h-fit group-data-vertical/tabs:w-auto group-data-vertical/tabs:flex-col group-data-vertical/tabs:in-data-[slot=field]:max-sm:h-fit group-data-vertical/tabs:pointer-coarse:h-fit",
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
        "data-active:border-input data-active:bg-segment-pill data-active:text-foreground",
        "group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5 group-data-vertical/tabs:pointer-coarse:h-10",
        className
      )}
      {...props}
    />
  )
}

/* What a tab shows is swapped at once: a fade began with an empty page. */
function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "min-w-0 flex-1 rounded-xl text-sm outline-none focus-visible:ring-3 focus-visible:ring-halo data-ending-style:hidden",
        className
      )}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
