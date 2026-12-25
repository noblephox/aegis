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

// Local edit: a CardAction is centred on the title's first line (22px,
// `--card-title-lh`). A full-size control (a button, pill or select) is higher than
// that line by `--card-action-shift` at both ends: the title goes down by it
// (`--card-action-drop`), so the control has the card's padding over it, as beside
// it. The cards beside it in a row follow (`--card-row-lift`, app/kit.css), so
// their titles stay level. Below, it overhangs the title's line, so what follows
// keeps its distance from the title; on a phone it does not. A tag, a legend or a
// 24px button fits as it is: 1px closer to the top than to the side.
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header [--card-action-h:2rem] [--card-action-shift:calc((var(--card-action-h)-var(--card-title-lh))/2)] group-data-[size=sm]/card:[--card-title-lh:1.25rem] pointer-coarse:[--card-action-h:2.5rem] [--card-action-drop:calc(var(--card-action-shift)*var(--card-row-lift,0))] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip])]:[--card-action-drop:var(--card-action-shift)] grid auto-rows-min items-start gap-x-3 gap-y-0.5 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto] has-[>[data-slot=card-description]]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

// Local edit: semantic heading level prop (h2/h3/h4/div) for valid document outlines.
// A 24px badge or tag in the title takes one title line, so the title stays level
// with the cards beside it.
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
        "font-heading text-(length:--card-title) leading-(--card-title-lh) font-semibold tracking-(--card-title-ls) text-balance [overflow-wrap:anywhere] group-data-[size=sm]/card:text-sm group-data-[size=sm]/card:leading-5 group-data-[size=sm]/card:tracking-normal mt-(--card-action-drop) [&_:is([data-slot=badge],[data-slot=tag])]:my-[calc((var(--card-title-lh)-1.5rem)/2)]",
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
        "max-w-[68ch] text-(length:--card-note) leading-(--card-note-lh) text-pretty [overflow-wrap:anywhere] text-muted-foreground",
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
        "col-start-2 row-span-2 row-start-1 mt-[calc(var(--card-action-drop)-var(--card-action-shift))] mb-[calc(var(--card-action-shift)*-1)] max-sm:mb-[calc(var(--card-action-drop)-var(--card-action-shift))] flex min-h-(--card-action-h) items-center self-start justify-self-end group-not-has-[>[data-slot=card-description]]/card-header:row-span-1",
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

// Local edit: `mt-auto`, so in a card stretched to its neighbour the footer is at the foot.
function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "mt-auto flex items-center rounded-b-xl border-t bg-subtle px-(--card-spacing) py-3",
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
