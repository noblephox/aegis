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

// Local edit: every title stands as far from the top as in a card without a
// control. What fits the title's line (22px, `--card-title-lh`: a tag, a legend, a
// 24px button), and an icon without an outline (a card's menu), is centred on it. A full-size control (a button, pill or select) has
// the card's padding over it, as beside it, and hangs over the line below
// (`--card-action-hang`), so what follows starts level with the cards beside it.
// On a phone and in a small card it does not hang: there is no room for it.
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header [--card-action-h:2rem] [--card-action-shift:calc((var(--card-action-h)-var(--card-title-lh))/2)] group-data-[size=sm]/card:[--card-title-lh:1.25rem] pointer-coarse:[--card-action-h:2.5rem] [--card-action-top:calc(var(--card-action-shift)*-1)] [--card-action-hang:var(--card-action-shift)] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip],[data-variant=ghost][data-size=icon])]:[--card-action-top:0px] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip],[data-variant=ghost][data-size=icon])]:[--card-action-hang:calc(var(--card-action-shift)*2)] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip],[data-variant=ghost][data-size=icon])]:max-sm:[--card-action-hang:0px] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip],[data-variant=ghost][data-size=icon])]:pointer-coarse:[--card-action-hang:0px] has-[[data-slot=card-action]_:is(button,a,input,[data-slot=skeleton]):not([data-size$=xs],[data-slot=entity-chip],[data-variant=ghost][data-size=icon])]:group-data-[size=sm]/card:[--card-action-hang:0px] grid auto-rows-min items-start gap-x-3 gap-y-0.5 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto] has-[>[data-slot=card-description]]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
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
        "font-heading text-(length:--card-title) leading-(--card-title-lh) font-semibold tracking-(--card-title-ls) text-balance [overflow-wrap:anywhere] group-data-[size=sm]/card:text-sm group-data-[size=sm]/card:leading-5 group-data-[size=sm]/card:tracking-normal [&_:is([data-slot=badge],[data-slot=tag])]:my-[calc((var(--card-title-lh)-1.5rem)/2)]",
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
        "col-start-2 row-span-2 row-start-1 mt-(--card-action-top) mb-[calc(var(--card-action-hang)*-1)] flex min-h-(--card-action-h) items-center self-start justify-self-end group-not-has-[>[data-slot=card-description]]/card-header:row-span-1",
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

// Local edit: `mt-auto`, so in a card stretched to its neighbour the footer is at the foot. A line and the quiet fill.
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
