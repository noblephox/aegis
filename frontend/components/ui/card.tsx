import * as React from "react"
import { cn } from "cn"

/**
 * A list inside a card reaches the card's edges, like a table: its hairlines
 * run the full width and its rows are padded as the card is. At the card's
 * end it takes the card's bottom padding too. Outside a card it changes
 * nothing.
 */
const CARD_BLEED =
  "-mx-[var(--card-spacing,0px)] last:-mb-[var(--card-spacing,0px)]"
/** Its rows' own inset: `--card-spacing` inside a Card, 16px inside `.surface`, 0px unframed. */
const CARD_INSET =
  "px-[var(--card-spacing,0px)] in-[.surface]:px-[var(--card-spacing,1rem)]"

function Card({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn(
        "group/card flex flex-col gap-(--card-gap) overflow-clip rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground shadow-surface ring-1 ring-card-edge has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 has-[>img:last-child]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl",
        className
      )}
      {...props}
    />
  )
}

// Local edit: every title is one 24px line (`leading-6`), and a CardAction overhangs
// it instead of making the header taller, so titles of neighbouring cards line up.
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-x-3 gap-y-0.5 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

// Local edit: semantic heading level prop (h2/h3/h4/div) for valid document outlines.
function CardTitle({
  className,
  as: Tag = "h3",
  ...props
}: React.ComponentProps<"div"> & {
  /** Card titles are headings; pick the level that fits the page outline. */
  as?: "h2" | "h3" | "h4" | "div"
}) {
  return (
    <Tag
      data-slot="card-title"
      className={cn(
        "font-heading text-[0.9375rem] leading-[1.375rem] font-semibold tracking-[-0.01em] text-balance [overflow-wrap:anywhere] group-data-[size=sm]/card:text-sm group-data-[size=sm]/card:leading-5 group-data-[size=sm]/card:tracking-normal",
        className
      )}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn(
        "max-w-[68ch] text-[0.8125rem] leading-[1.125rem] text-pretty text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 flex min-h-8 items-center self-start justify-self-end pointer-coarse:min-h-10 group-not-has-data-[slot=card-description]/card-header:row-span-1",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-(--card-spacing)", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-xl border-t bg-subtle px-(--card-spacing) py-3",
        className
      )}
      {...props}
    />
  )
}

export {
  CARD_BLEED,
  CARD_INSET,
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
