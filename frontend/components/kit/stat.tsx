import { Children, Fragment, isValidElement } from "react"

import { CutText } from "@/components/kit/cut-text"
import { DEFINITION_LABEL, DEFINITION_VALUE } from "@/components/kit/definition"
import { compact, isCompacted, isNumericValue, num } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * A count as a reader sees it (`compact`): full digits below 1,000,000,
 * "1.2M" / "4.5B" from there, with the exact number on hover (`title`) and
 * as the accessible text. `prefix`/`suffix` ride along ("/min", "$").
 * Strips, KPIs and Facts take a plain `number` value and do this for you;
 * use it directly in table cells and running text.
 *
 *   <BigNumber value={row.throughput} suffix="/min" />
 */
export function BigNumber({
  value,
  prefix = "",
  suffix = "",
  className,
}: {
  value: number | null | undefined
  prefix?: string
  suffix?: string
  className?: string
}) {
  const shown = `${prefix}${compact(value)}${suffix}`
  if (!isCompacted(value))
    return <span className={cn("tabular-nums", className)}>{shown}</span>
  const exact = `${prefix}${num(value)}${suffix}`
  return (
    <span
      data-slot="big-number"
      title={exact}
      className={cn("tabular-nums", className)}
    >
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{exact}</span>
    </span>
  )
}

/** Base headline figure typography without `tabular-nums` (use `figureClass(value)` to guard non-numeric strings). */
export const FIGURE_BASE = "text-2xl font-medium tracking-tight"

/**
 * How a headline figure is set, wherever one leads: a live figure,
 * a timer. The figures of a strip are 14px (`FigureLine`).
 */
export const FIGURE = `${FIGURE_BASE} tabular-nums`

/** Headline figure classes with `tabular-nums` applied only to numeric values. */
export function figureClass(value: unknown): string {
  return cn(FIGURE_BASE, isNumericValue(value) && "tabular-nums")
}

export type FigureTone = "default" | "ok" | "warn" | "info" | "danger" | "muted"

export const FIGURE_TONE: Record<FigureTone, string> = {
  default: "",
  ok: "text-ok-label",
  warn: "text-warn-label",
  info: "text-info-label",
  danger: "text-danger-label",
  muted: "text-muted-foreground",
}

/** Read out after a figure whose tone is a warning, for who does not see the colour. */
export function toneWord(tone: FigureTone) {
  const word = tone === "danger" ? "critical" : tone === "warn" ? "warning" : ""
  // An element, not a component: a table measures its cells from elements.
  return word ? (
    <span className="sr-only select-none">{`, ${word}`}</span>
  ) : null
}

/**
 * The figure line of a strip's cell (Facts, Stat, KpiStripItem): the 14px
 * figure, then what is said about it at 12px on the same baseline. The note
 * drops under the figure only where the cell has no room for both. A value
 * that is a number or a time gets fixed-width digits; words don't (they widen
 * the dash in "AP-SOUTH" and "tier-3").
 */
export function FigureLine({
  as: Line = "div",
  value,
  mono = false,
  tone = "default",
  change,
  note,
}: {
  as?: "div" | "dd"
  value: React.ReactNode
  /** Monospace identifier/parameter styling on the same baseline as sibling figures. */
  mono?: boolean
  /** Semantic color tone so colored strings keep primitive CutText + tabular-nums. */
  tone?: FigureTone
  /** Between the two: a Delta. */
  change?: React.ReactNode
  note?: React.ReactNode
}) {
  return (
    <Line
      data-slot="figure-line"
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5"
    >
      {/* Text truncates (its full text is a tooltip while it is cut); chips
          and other nodes wrap, so their focus rings are never clipped. A
          plain number is a count: compact from 1M, exact on hover. */}
      {typeof value === "number" ? (
        <span
          className={cn(
            DEFINITION_VALUE,
            "min-h-6 truncate leading-6 font-medium",
            FIGURE_TONE[tone]
          )}
        >
          <BigNumber value={value} />
          {toneWord(tone)}
        </span>
      ) : typeof value === "string" ? (
        <CutText
          text={String(value)}
          translate={mono ? "no" : undefined}
          className={cn(
            DEFINITION_VALUE,
            "min-h-6 leading-6 font-medium",
            (mono || isNumericValue(value)) && "tabular-nums",
            FIGURE_TONE[tone]
          )}
        >
          {/* Inside the 14px line, so its baseline is the siblings'. */}
          {mono ? <span className="font-mono text-xs">{value}</span> : value}
          {toneWord(tone)}
        </CutText>
      ) : (
        <span
          className={cn(
            DEFINITION_VALUE,
            "flex min-h-6 max-w-full flex-wrap items-center gap-1 leading-6 font-medium not-has-[a,button,[data-slot=overflow-wrap],[data-slot=entity-chip]]:overflow-hidden [&>:not([data-slot=overflow-wrap]):not([data-slot=entity-chip]):not([data-slot=status-text]):not(a):not(button)]:max-w-full [&>:not([data-slot=overflow-wrap]):not([data-slot=entity-chip]):not([data-slot=status-text]):not(a):not(button)]:min-w-0 [&>:not([data-slot=overflow-wrap]):not([data-slot=entity-chip]):not([data-slot=status-text]):not(a):not(button)]:truncate",
            !change && !note
              ? "w-full"
              : "has-[[data-slot=overflow-wrap]]:flex-1",
            FIGURE_TONE[tone]
          )}
        >
          {value}
          {toneWord(tone)}
        </span>
      )}
      {change}
      {note ? (
        <span
          data-slot="figure-note"
          className={cn(
            "min-w-0 text-xs text-muted-foreground",
            (Boolean(change) || isNumericValue(note)) && "tabular-nums"
          )}
        >
          {note}
        </span>
      ) : null}
    </Line>
  )
}

/** A labelled, read-only figure in two lines: the kicker label, then the figure
 *  with its note beside it. Use in a row of 2–6, inside a Card or a StatGrid. */
export function Stat({
  label,
  value,
  tone,
  hint,
  change,
  className,
  ...props
}: {
  label: string
  value: React.ReactNode
  tone?: FigureTone
  /** A few words beside the value: a unit, a comparison. */
  hint?: React.ReactNode
  /** Between the two: a Delta. */
  change?: React.ReactNode
  className?: string
  "data-slot"?: string
}) {
  return (
    <div
      {...props}
      data-badge-size="regular"
      className={cn(
        // gap-1: the same rhythm as the Facts strip. min-w-0: a long value
        // never widens its column past the strip's share.
        "grid min-w-0 content-start gap-1",
        className
      )}
    >
      {/* One line, so every value in a row starts at the same y. */}
      <CutText
        text={typeof label === "string" ? label : undefined}
        className={cn(DEFINITION_LABEL, "h-4 min-w-0")}
      >
        {label}
      </CutText>
      <FigureLine value={value} tone={tone} change={change} note={hint} />
    </div>
  )
}

/** Count rendered cells inside a `surface-divided` strip (flattening fragments, skipping empty nodes). */
export function countDividedCells(children: React.ReactNode): number {
  let count = 0
  Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === "boolean")
      return
    if (
      isValidElement<{ children?: React.ReactNode }>(child) &&
      child.type === Fragment
    ) {
      count += countDividedCells(child.props.children)
    } else {
      count += 1
    }
  })
  return count
}

const DIVIDED_STRIP_CLASSES = {
  stats: {
    mid2: "@[480px]/stats:grid-cols-2",
    mid3: "@[480px]/stats:grid-cols-3",
    mid3Rem0: "@[480px]/stats:[&>*:last-child]:col-span-1",
    mid3Rem1: "@[480px]/stats:[&>*:last-child]:col-span-3",
    mid3Rem2: "@[480px]/stats:[&>*:last-child]:col-span-2",
    singleRow:
      "@[48rem]/stats:auto-cols-fr @[48rem]/stats:grid-flow-col @[48rem]/stats:grid-cols-none @[48rem]/stats:[&>*:last-child]:col-span-1",
    wide4: "@[48rem]/stats:grid-cols-4",
    wide4Rem0: "@[48rem]/stats:[&>*:last-child]:col-span-1",
    wide4Rem1: "@[48rem]/stats:[&>*:last-child]:col-span-4",
    wide4Rem2: "@[48rem]/stats:[&>*:last-child]:col-span-3",
    wide4Rem3: "@[48rem]/stats:[&>*:last-child]:col-span-2",
  },
  strip: {
    mid2: "@[480px]/strip:grid-cols-2",
    mid3: "@[480px]/strip:grid-cols-3",
    mid3Rem0: "@[480px]/strip:[&>*:last-child]:col-span-1",
    mid3Rem1: "@[480px]/strip:[&>*:last-child]:col-span-3",
    mid3Rem2: "@[480px]/strip:[&>*:last-child]:col-span-2",
    singleRow:
      "@[48rem]/strip:auto-cols-fr @[48rem]/strip:grid-flow-col @[48rem]/strip:grid-cols-none @[48rem]/strip:[&>*:last-child]:col-span-1",
    wide4: "@[48rem]/strip:grid-cols-4",
    wide4Rem0: "@[48rem]/strip:[&>*:last-child]:col-span-1",
    wide4Rem1: "@[48rem]/strip:[&>*:last-child]:col-span-4",
    wide4Rem2: "@[48rem]/strip:[&>*:last-child]:col-span-3",
    wide4Rem3: "@[48rem]/strip:[&>*:last-child]:col-span-2",
  },
} as const

/**
 * Shared `.surface-divided` grid breakpoint & last-cell span classes used by
 * `StatGrid` and `KpiStrip` (app/kit.css sets the cells' height and insets,
 * the same as in `Facts`): two columns below 480px, two (for 2 or 4 items)
 * or three from 480px, and one horizontal row for up to 6 items or a 4-column
 * grid for 7+ from 768px up.
 */
export function dividedStripGridClasses(
  n: number,
  container: keyof typeof DIVIDED_STRIP_CLASSES = "stats"
): string {
  const c = DIVIDED_STRIP_CLASSES[container]
  const singleRow = n <= 6
  const midCols = n === 2 || n === 4 ? 2 : 3
  return cn(
    "surface-divided grid-cols-2 *:px-(--strip-px)",
    n % 2 === 1 && "[&>*:last-child]:col-span-2",
    midCols === 2
      ? c.mid2
      : cn(
          c.mid3,
          n % 3 === 0 && c.mid3Rem0,
          n % 3 === 1 && c.mid3Rem1,
          n % 3 === 2 && c.mid3Rem2
        ),
    singleRow
      ? c.singleRow
      : cn(
          c.wide4,
          n % 4 === 0 && c.wide4Rem0,
          n % 4 === 1 && c.wide4Rem1,
          n % 4 === 2 && c.wide4Rem2,
          n % 4 === 3 && c.wide4Rem3
        )
  )
}

/**
 * A strip of stats separated by hairlines rather than chopped into cards.
 * Children are <Stat>s; adapts to its own container (`@container/stats`):
 * two columns below 480px, two (for 2 or 4 items) or three from 480px, and
 * one horizontal row for up to 6 items or a 4-column grid for 7+ from 768px up.
 */
export function StatGrid({
  children,
  empty,
  className,
}: {
  children: React.ReactNode
  /** Shown when there are no cells to render. */
  empty?: React.ReactNode
  className?: string
}) {
  const count = countDividedCells(children)
  if (count === 0) return empty ?? null
  return (
    <div
      data-slot="stat-grid"
      className={cn("@container/stats min-w-0", className)}
    >
      <div
        data-slot="stat-grid-list"
        className={dividedStripGridClasses(count, "stats")}
      >
        {children}
      </div>
    </div>
  )
}
