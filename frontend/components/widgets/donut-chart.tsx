"use client"

import { useMemo, useRef, useState } from "react"
import { Label, Pie, PieChart } from "recharts"

import { FadeScroll } from "@/components/kit/capped-list"
import { CutText } from "@/components/kit/cut-text"
import {
  CHART_ANIMATION_DURATION,
  CHART_ANIMATION_EASING,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  useChartAnimateOnce,
  type ChartConfig,
} from "@/components/ui/chart"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  chartColor,
  ChartKey,
  KEY_MARK,
  type ChartSeries,
  type ValueUnit,
} from "@/components/widgets/chart-card"
import { useReducedMotion } from "@/components/widgets/sparkline"
import { useRootFont } from "@/hooks/use-root-font"
import { partsCaption } from "@/lib/chart-caption"
import { compact, isCompacted, num, share } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * The figure inside a ring: bold visual anchor for short totals, stepping down
 * as length grows or when a narrow gauge radius constrains the inner arch.
 */
export function ringFigure(text: string, outerRadius?: number) {
  const base = "fill-foreground tracking-tight tabular-nums"
  if (outerRadius !== undefined && outerRadius < 68) {
    return cn(base, "text-lg font-medium")
  }
  if (outerRadius !== undefined && outerRadius < 80) {
    return cn(
      base,
      text.length > 8 ? "text-lg font-medium" : "text-xl font-medium"
    )
  }
  return cn(
    base,
    text.length <= 5
      ? "text-3xl font-semibold"
      : text.length <= 8
        ? "text-2xl font-medium"
        : "text-lg font-medium"
  )
}

/** Per-size SVG `<tspan>` baseline Y-offsets matching `ringFigure` font tiers. */
export function ringFigureOffsets(text: string, outerRadius?: number) {
  if (outerRadius !== undefined && outerRadius < 68) {
    return { figure: -1, label: 15, gaugeFigure: -17, gaugeLabel: -3 }
  }
  if (outerRadius !== undefined && outerRadius < 80) {
    return { figure: 0, label: 17, gaugeFigure: -20, gaugeLabel: -5 }
  }
  if (text.length <= 5)
    return { figure: 2, label: 20, gaugeFigure: -26, gaugeLabel: -6 }
  if (text.length <= 8)
    return { figure: 0, label: 17, gaugeFigure: -25, gaugeLabel: -6 }
  return { figure: -1, label: 15, gaugeFigure: -23, gaugeLabel: -6 }
}

/** Parts shown before the rest fold into "Other (n)": four and Other. */
export const DONUT_MAX_PARTS = 5
/** Max folded parts shown inline in a hover tooltip before "+N more". */
export const FOLDED_TOOLTIP_CAP = 12
/** Max folded parts rendered inside the scrollable "Other (n)" popover. */
export const FOLDED_POPOVER_CAP = 100

type DonutPart = ChartSeries & { value: number }
type FoldedPart = { key: string; label: string; value: number }
export type DonutRow = DonutPart & {
  fill: string
  folded?: string[]
  foldedParts?: readonly FoldedPart[]
}

/**
 * The parts as drawn: zeros left out; past `DONUT_MAX_PARTS`, the four
 * largest (in their own order) and "Other (n)" for the rest, so every colour
 * means one part and the key stays as tall as a four-part one. The ring and
 * the key both draw these rows, so they always agree.
 */
export function donutRows(parts: readonly DonutPart[]): DonutRow[] {
  // Filter non-positive and non-finite parts before assigning shades so
  // visible slices always use the strongest contiguous chart steps.
  const rows = parts
    .filter((part) => Number.isFinite(part.value) && part.value > 0)
    .map((part, index) => ({ ...part, fill: part.color ?? chartColor(index) }))
  if (rows.length <= DONUT_MAX_PARTS) return rows
  const kept = new Set(
    [...rows]
      .sort((a, b) => b.value - a.value)
      .slice(0, DONUT_MAX_PARTS - 1)
      .map((row) => row.key)
  )
  const rest = rows.filter((row) => !kept.has(row.key))
  return [
    ...rows
      .filter((row) => kept.has(row.key))
      // Ink by position, so a kept part never repeats another's shade.
      .map((row, index) => ({
        ...row,
        fill: row.color ?? chartColor(index),
      })),
    {
      key: "__other",
      label: `Other (${num(rest.length)})`,
      value: rest.reduce((sum, row) => sum + row.value, 0),
      fill: chartColor(DONUT_MAX_PARTS - 1),
      folded: rest.map((row) => row.label),
      foldedParts: rest.map(({ key, label, value }) => ({ key, label, value })),
    },
  ]
}

/** The ring of a total of 0: the empty track (surface-aware var(--track)). */
const EMPTY = [{ key: "none", value: 1, fill: "var(--track)" }]
const INITIAL_DIMENSION = { width: 200, height: 200 }

export function FoldedBreakdown({
  row,
  exact,
  maxItems = FOLDED_POPOVER_CAP,
}: {
  row: DonutRow
  exact: (value: number) => string
  /** Cap rendered folded rows so tooltips and popovers never grow unbounded. */
  maxItems?: number
}) {
  const folded = row.foldedParts
  if (!folded?.length) return null
  const limit = Math.max(1, maxItems)
  const visible =
    folded.length > limit
      ? [...folded].sort((a, b) => b.value - a.value).slice(0, limit)
      : folded
  const remaining = folded.length - visible.length
  return (
    <div className="grid w-full gap-1.5">
      <div className="flex w-full items-center gap-2">
        <span
          aria-hidden
          className={KEY_MARK}
          style={{ backgroundColor: row.fill }}
        />
        <div className="flex flex-1 items-center justify-between gap-4 leading-none">
          <span className="text-muted-foreground">{row.label}</span>
          <span
            data-slot="chart-tooltip-value"
            className="font-medium text-foreground tabular-nums"
          >
            {exact(row.value)}
          </span>
        </div>
      </div>
      <div className="border-t border-border pt-1.5">
        {/* Over the popup's own padding: a part is cut at its edge. */}
        <FadeScroll
          contain
          label={row.label}
          className="-mx-2.5 -my-1.5 max-h-59 rounded-none px-2.5 py-1.5"
        >
          <ul data-slot="donut-folded-list" className="grid gap-1">
            {visible.map((part) => (
              <li
                key={part.key}
                className="flex items-center justify-between gap-4 leading-none"
              >
                <CutText className="text-muted-foreground">
                  {part.label}
                </CutText>
                <span className="shrink-0 font-medium text-foreground tabular-nums">
                  {exact(part.value)}
                </span>
              </li>
            ))}
            {remaining > 0 ? (
              <li className="pt-0.5 leading-none text-muted-foreground tabular-nums">
                +{num(remaining)} more
              </li>
            ) : null}
          </ul>
        </FadeScroll>
      </div>
    </div>
  )
}

export function FoldedKeyLabel({
  row,
  exact,
}: {
  row: DonutRow
  exact: (value: number) => string
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const handleBlur = (event: React.FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget as Node | null
    if (
      next &&
      (triggerRef.current?.contains(next) || popupRef.current?.contains(next))
    ) {
      return
    }
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={160}
        closeDelay={180}
        render={
          <button
            ref={triggerRef}
            type="button"
            data-slot="donut-other-trigger"
            onFocus={(event) => {
              if (event.currentTarget.matches(":focus-visible")) setOpen(true)
            }}
            onBlur={handleBlur}
            className="relative touch-hit min-w-0 cursor-help truncate rounded-xs text-left transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        {row.label}
      </PopoverTrigger>
      <PopoverContent
        ref={popupRef}
        align="start"
        side="top"
        sideOffset={6}
        initialFocus={false}
        aria-label={row.label}
        onBlur={handleBlur}
        className="w-fit min-w-40 max-w-64 gap-1.5 px-2.5 py-1.5 text-xs"
      >
        <FoldedBreakdown
          row={row}
          exact={exact}
          maxItems={FOLDED_POPOVER_CAP}
        />
      </PopoverContent>
    </Popover>
  )
}

/**
 * How a whole splits into parts: a thick ring of rounded chunks, clockwise
 * from the top, with the total in its middle, and the parts listed with their
 * figure and share: beside the ring when the card is wide enough, else under
 * it. A part worth 0 is left out, of the ring and of the list; past five
 * parts the four largest stay and the rest fold into "Other (n)" (its parts
 * on hover). A share that rounds to nothing reads "<1%". Figures are
 * `compact` (full digits below 1M), exact in the tooltip.
 */
export function DonutChart({
  parts,
  totalLabel = "Total",
  unit,
  summary,
  className,
}: {
  parts: readonly DonutPart[]
  /** Under the total in the ring's middle: what it counts. */
  totalLabel?: string
  unit?: ValueUnit
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const scale = useRootFont() / 16
  const print = (value: number) =>
    `${unit?.prefix ?? ""}${compact(value)}${unit?.suffix ?? ""}`
  const exact = (value: number) =>
    `${unit?.prefix ?? ""}${num(value)}${unit?.suffix ?? ""}`
  const rows = useMemo(() => donutRows(parts), [parts])
  const total = useMemo(
    () => rows.reduce((sum, row) => sum + row.value, 0),
    [rows]
  )
  const config = useMemo<ChartConfig>(
    () =>
      Object.fromEntries(
        rows.map((row) => [row.key, { label: row.label, color: row.fill }])
      ),
    [rows]
  )
  const signature = useMemo(
    () => rows.map((row) => `${row.key}:${row.value}`).join("|"),
    [rows]
  )
  const shouldAnimate = useChartAnimateOnce(signature, reduced)
  return (
    <figure
      data-slot="donut-chart"
      className={cn("@container/donut my-auto", className)}
    >
      <figcaption className="sr-only">
        {summary} {partsCaption(rows, exact, share, totalLabel)}
      </figcaption>
      {/* Inside the container: an element cannot size itself by its own query.
          In a wide card the key keeps its size and ends at the card's text
          edge; the ring stands in the middle of the rest. */}
      <div
        className={cn(
          "grid items-center gap-4",
          rows.length > 0 &&
            "@[26rem]/donut:grid-cols-[minmax(12.5rem,1fr)_minmax(0,18rem)] @[26rem]/donut:gap-6"
        )}
      >
        <ChartContainer
          aria-hidden
          config={config}
          initialDimension={INITIAL_DIMENSION}
          className="mx-auto aspect-square h-50"
        >
          <PieChart accessibilityLayer={false}>
            <ChartTooltip
              cursor={false}
              active={rows.length === 0 ? false : undefined}
              content={
                <ChartTooltipContent
                  hideLabel
                  nameKey="key"
                  className="min-w-40"
                  formatter={(_value, _name, item) => {
                    const hovered = item.payload as DonutRow | undefined
                    return hovered?.foldedParts?.length ? (
                      <FoldedBreakdown
                        row={hovered}
                        exact={exact}
                        maxItems={FOLDED_TOOLTIP_CAP}
                      />
                    ) : undefined
                  }}
                  // Exact on hover: the ring and the key may say "1.2M".
                  valueFormatter={(value) =>
                    typeof value === "number" ? exact(value) : String(value)
                  }
                />
              }
            />
            <Pie
              key={rows.length > 0 ? "filled" : "empty"}
              data={rows.length ? rows : EMPTY}
              dataKey="value"
              nameKey="key"
              startAngle={90}
              endAngle={-270}
              // Its box is in rem: the ring grows with the letters in it.
              innerRadius={71 * scale}
              outerRadius={95 * scale}
              // A lone part is a whole ring: nothing to set it apart from.
              paddingAngle={rows.length > 1 ? 3 : 0}
              cornerRadius={rows.length > 1 ? 7 : 0}
              // A small part is still a chunk, not a splinter.
              minAngle={10}
              stroke="none"
              // The ring is decorative (the key beside it is the text): no tab stop.
              rootTabIndex={-1}
              isAnimationActive={shouldAnimate && rows.length > 0}
              // At once: a Pie waits 400ms by default, an empty hole on load.
              animationBegin={0}
              animationDuration={CHART_ANIMATION_DURATION}
              animationEasing={CHART_ANIMATION_EASING}
            >
              <Label
                content={({ viewBox }) => {
                  if (!(viewBox && "cx" in viewBox && "cy" in viewBox))
                    return null
                  const cy = viewBox.cy ?? 0
                  const totalText = print(total)
                  const offsets = ringFigureOffsets(totalText)
                  return (
                    <text textAnchor="middle" x={viewBox.cx} y={cy}>
                      <tspan
                        className={ringFigure(totalText)}
                        x={viewBox.cx}
                        y={cy + offsets.figure * scale}
                      >
                        {totalText}
                      </tspan>
                      <tspan
                        className="fill-muted-foreground text-xs"
                        x={viewBox.cx}
                        y={cy + offsets.label * scale}
                      >
                        {totalLabel}
                      </tspan>
                    </text>
                  )
                }}
              />
            </Pie>
          </PieChart>
        </ChartContainer>
        {rows.length > 0 ? (
          <ChartKey
            items={rows.map((row) => ({
              key: row.key,
              label: row.foldedParts?.length ? (
                <FoldedKeyLabel row={row} exact={exact} />
              ) : (
                row.label
              ),
              color: row.fill,
              value: print(row.value),
              exact: isCompacted(row.value) ? exact(row.value) : undefined,
              share: total ? share(row.value / total) : undefined,
            }))}
          />
        ) : null}
      </div>
    </figure>
  )
}
