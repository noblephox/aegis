import { XIcon } from "lucide-react"

import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { CutText } from "@/components/kit/cut-text"
import { TONE_ICON } from "@/components/kit/status-badge"
import { cn } from "@/lib/utils"

/** A value in a chart: its key in the data, its name, and its colour. */
export type ChartSeries = {
  key: string
  label: string
  /** A CSS colour, for a series that means something: `CHART_TONE.warn`.
   *  By default the series take the neutral palette (`chartColor`). */
  color?: string
}

/**
 * The nth series' colour: a grey of the base, strongest first
 * (`--chart-1..6`; docs/COLOR.md "Charts"). Never the accent: a chart is
 * neutral, or it shows a status. Past six series, fold the rest into "Other". A series that is a state
 * passes `CHART_TONE` instead.
 */
const CHART_INK = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
] as const

export function chartColor(index: number) {
  return CHART_INK[index % CHART_INK.length]
}

/**
 * Colours for a series that is a state (normal, info, warning, critical),
 * the same hues as `StatusBadge` / `TONE_DOT`, as bright chart lines
 * (`--chart-ok` and siblings, generated into app/themes.css). One token
 * per status tone across every chart and every theme.
 */
export const CHART_TONE = {
  ok: "var(--chart-ok)",
  warn: "var(--chart-warn)",
  danger: "var(--chart-danger)",
  info: "var(--chart-info)",
} as const

/** The same tones as background classes, for chart marks drawn as HTML
 *  (day cells, legend keys). */
export const CHART_TONE_BG = {
  ok: "bg-chart-ok",
  warn: "bg-chart-warn",
  danger: "bg-chart-danger",
  info: "bg-chart-info",
} as const

/**
 * The sign on a chart mark whose colour is a state and that has no word or
 * figure beside it (a day cell): the badge's own icon, so the state is never
 * told by colour alone. What is well has none. Its key shows the same sign
 * (`KEY_MARK_SIGNED`).
 */
export function ChartMarkIcon({ tone }: { tone: keyof typeof CHART_TONE }) {
  if (tone === "ok") return null
  const Icon = TONE_ICON[tone]
  return <Icon aria-hidden className="size-3 text-chart-mark" />
}

/** "$1.2K": the figure in compact form with its unit around it. */
export type ValueUnit = { prefix?: string; suffix?: string }

/**
 * The frame every chart widget sits in: a title, an optional note at the
 * right of its line, an optional control in the corner (a `FilterField`
 * pill, as everywhere), the chart, and an optional footer line. The note is a
 * fact the title does not say (the period, the count); it is the first to be
 * cut when the line is narrow. No fact, no note.
 */
export function ChartCard({
  title,
  titleAs = "h2",
  description,
  action,
  footer,
  children,
  className,
}: {
  title: string
  /** Heading level for the card title (default `h2`; pass `h3` inside a `Section`). */
  titleAs?: "h2" | "h3"
  /** The note on the title's line. */
  description?: string
  /** In the header's corner: a period or metric pill. */
  action?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <Card data-widget="chart-card" className={cn("min-w-0", className)}>
      <CardHeader className="flex items-baseline gap-x-3 not-has-data-[slot=card-description]:items-baseline">
        <CardTitle as={titleAs} className="min-w-0">
          {title}
        </CardTitle>
        {description ? (
          // Gives up all of its width before the title gives up any.
          <CutText
            data-slot="chart-card-meta"
            className="ml-auto min-w-0 shrink-[9999] text-xs leading-4 text-muted-foreground"
          >
            {description}
          </CutText>
        ) : null}
        {action ? (
          <CardAction
            className={cn(
              "shrink-0 self-start group-not-has-data-[slot=card-description]/card-header:self-start",
              description ? undefined : "ml-auto"
            )}
          >
            {action}
          </CardAction>
        ) : null}
      </CardHeader>
      {/* Fills the card, so a ring can sit in the middle of a card that is
          taller than it (stretched to its neighbour's height). */}
      <CardContent className="flex min-w-0 flex-1 flex-col">
        {children}
      </CardContent>
      {footer ? (
        <CardFooter className="text-xs text-muted-foreground">
          {footer}
        </CardFooter>
      ) : null}
    </Card>
  )
}

/** The one picked mark of a chart (an hour, a day): a neutral frame inside its
 *  edge, so nothing shows between the two. */
export const PICKED_MARK = "inset-ring-2 inset-ring-foreground"

/**
 * What the picked mark of a chart holds, opened under the chart in its card:
 * a quiet box of its own, so it needs no lines, not over it and not between
 * its few rows. Its cross and Escape close it; `onClose` puts the focus back
 * on the mark. Give it a `key` per mark.
 *
 *   {picked ? (
 *     <ChartDetail key={picked.id} title="Tuesday 03:00 UTC" note="3 runs"
 *       closeLabel="Clear selected hour" onClose={clear}>...</ChartDetail>
 *   ) : null}
 */
export function ChartDetail({
  title,
  note,
  closeLabel,
  onClose,
  children,
}: {
  title: string
  /** After the title, muted: a count, the day's figures. */
  note?: React.ReactNode
  /** The cross's name: "Clear selected hour". */
  closeLabel: string
  onClose: () => void
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="chart-detail"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return
        event.preventDefault()
        onClose()
      }}
      // 16px round what is drawn. The cross is a dialog's (32px): its square is
      // 8px from both edges, and the cross itself ends where the rows end.
      className="grid min-w-0 animate-in grid-cols-[minmax(0,1fr)] gap-1 rounded-lg bg-muted px-4 pt-2 pb-3 duration-150 ease-out fade-in-0 has-[>:only-child]:pb-2 motion-reduce:animate-none"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 py-1.5 text-sm leading-5 font-medium tabular-nums">
          {title}{" "}
          {note ? (
            <span className="ml-1 text-xs font-normal text-muted-foreground">
              {note}
            </span>
          ) : null}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={closeLabel}
          onClick={onClose}
          className="-mr-2"
        >
          {/* As large as the title's letters (14px), as every corner cross. */}
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
      {children}
    </div>
  )
}

/** The colour mark in every chart key and legend. */
export const KEY_MARK = "size-2 shrink-0 rounded-xs"
/** The same with room for a `ChartMarkIcon`. */
export const KEY_MARK_SIGNED =
  "grid size-4 shrink-0 place-items-center rounded-xs"

/** A chart's key as a list: a colour mark, the name, the figure, and a share.
 *  The columns are shared, so the figures end on one edge whatever the share. */
export function ChartKey({
  items,
  className,
}: {
  items: readonly {
    key: string
    label: React.ReactNode
    color: string
    value: React.ReactNode
    /** The exact figure when `value` is compact ("1.2M"): on hover. */
    exact?: string
    share?: string
    /** More on hover of the name: the parts an "Other (n)" folds. */
    title?: string
  }[]
  className?: string
}) {
  if (items.length === 0) return null
  return (
    <dl
      data-slot="chart-key"
      className={cn(
        "grid min-w-0 gap-x-2 gap-y-2.5",
        items.some((item) => item.share)
          ? "grid-cols-[minmax(0,1fr)_auto_auto]"
          : "grid-cols-[minmax(0,1fr)_auto]",
        className
      )}
    >
      {items.map((item) => (
        <div
          key={item.key}
          className="col-span-full grid grid-cols-subgrid items-baseline text-sm"
        >
          <dt
            className={cn(
              "flex min-w-0 items-baseline gap-2 text-muted-foreground",
              item.title && "cursor-help"
            )}
            title={item.title}
          >
            <span
              aria-hidden
              className={cn(KEY_MARK, "self-center")}
              style={{ backgroundColor: item.color }}
            />
            {typeof item.label === "string" ? (
              <CutText>{item.label}</CutText>
            ) : (
              item.label
            )}
          </dt>
          <dd className="text-end font-medium tabular-nums" title={item.exact}>
            {item.exact ? (
              <>
                <span aria-hidden>{item.value}</span>
                <span className="sr-only">{item.exact}</span>
              </>
            ) : (
              item.value
            )}
          </dd>
          {item.share ? (
            <dd className="text-end text-xs text-muted-foreground tabular-nums">
              {item.share}
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  )
}
