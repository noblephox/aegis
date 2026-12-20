import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { CutText } from "@/components/kit/cut-text"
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

/** The colour mark in every chart key and legend. */
export const KEY_MARK = "size-2 shrink-0 rounded-xs"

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
