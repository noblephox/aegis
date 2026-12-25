"use client"

import { useMemo } from "react"
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  Rectangle,
  usePlotArea,
  XAxis,
  YAxis,
  ZIndexLayer,
} from "recharts"

import {
  CHART_ANIMATION_DURATION,
  CHART_ANIMATION_EASING,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  useChartAnimateOnce,
  type ChartConfig,
} from "@/components/ui/chart"
import {
  chartColor,
  type ChartSeries,
  type ValueUnit,
} from "@/components/widgets/chart-card"
import { useReducedMotion } from "@/components/widgets/sparkline"
import {
  AXIS_LABEL_LOOK,
  LINE_DASH,
  valueAxisWidth,
} from "@/components/kit/time-series"
import { useRootFont } from "@/hooks/use-root-font"
import { seriesCaption } from "@/lib/chart-caption"
import { compact, num } from "@/lib/format"
import { textWidth } from "@/lib/text-width"
import { cn } from "@/lib/utils"

export type SeriesShape = "line" | "dashed" | "area" | "bar"

const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0]
const CHART_MARGIN = { top: 8, right: 4, bottom: 0, left: 0 }
const LINE_CURSOR = { stroke: "var(--chart-cursor)", strokeWidth: 1 }
/** Over the grid and areas, under the bars: Recharts' own layer for a band. */
const BAND_LAYER = 200
/** The least room between two labels of the x axis. */
const LABEL_GAP = 8

/**
 * The hover band behind a bar. Recharts draws one only in a `BarChart`; a
 * `ComposedChart` gets a line. Recharts passes the props but `rows`, and
 * `ChartContainer` colours it.
 */
function BarCursor({
  rows,
  points,
  top,
  width = 0,
  height,
  className,
}: {
  rows: number
  points?: readonly { x: number }[]
  top?: number
  width?: number
  height?: number
  className?: string
}) {
  if (!points?.length) return null
  const band = width / rows
  return (
    <ZIndexLayer zIndex={BAND_LAYER}>
      <Rectangle
        className={className}
        x={points[0].x - band / 2}
        y={top}
        width={band}
        height={height}
      />
    </ZIndexLayer>
  )
}

/**
 * Which rows the x axis names: every one, every second, every third, whichever
 * fits `width`. One step, counted back from the newest row, which always has
 * its name.
 */
export function namedRows(
  names: readonly string[],
  width: number,
  hasBars: boolean,
  rootFontPx = 16
) {
  const last = names.length - 1
  // A row with bars has a band of its own; a line runs from edge to edge.
  const each = width / (hasBars ? names.length : Math.max(1, last))
  const half = names.map(
    (name) => (textWidth(name, AXIS_LABEL_LOOK) * rootFontPx) / 16 / 2
  )
  // Recharts keeps the last name inside the chart: it moves to its neighbour.
  const moved = Math.max(
    0,
    half[last] - CHART_MARGIN.right - (hasBars ? each / 2 : 0)
  )
  const fits = (step: number) => {
    for (let i = last; i >= step; i -= step) {
      const room = step * each - (i === last ? moved : 0)
      if (room < half[i] + LABEL_GAP + half[i - step]) return false
    }
    return true
  }
  let step = 1
  while (!fits(step)) step++
  return names.flatMap((_, i) => ((last - i) % step ? [] : [i]))
}

/** The x axis, by row number: two rows may have the same name. */
function RowAxis({
  data,
  xKey,
  hasBars,
}: {
  data: readonly Record<string, string | number>[]
  xKey: string
  hasBars: boolean
}) {
  const width = usePlotArea()?.width ?? 0
  const rootFontPx = useRootFont()
  const axis = useMemo(() => {
    const names = data.map((row) => String(row[xKey] ?? ""))
    return {
      ticks: namedRows(names, width, hasBars, rootFontPx),
      tickFormatter: (row: number) => names[row],
    }
  }, [data, xKey, width, hasBars, rootFontPx])
  return (
    <XAxis
      {...axis}
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      // The step has seen to the room.
      minTickGap={0}
    />
  )
}

/**
 * Figures over categories or time: any mix of lines, dashed lines, areas and
 * bars on one axis (a `ComposedChart`). `data` is one row per x position;
 * each series reads its `key` from the row and `xKey` names the label.
 * Bars stack when `stacked`. It draws in on load (not under reduced motion).
 * `height` is the least it takes: it grows with a card stretched to its neighbour.
 *
 * A screen reader hears `summary` (what the chart is) and then the figures,
 * from the data: the range, and each series' latest, high and low.
 */
export function SeriesChart({
  data,
  xKey,
  series,
  stacked = false,
  height = 240,
  mobileHeight,
  unit,
  format,
  legend,
  summary,
  className,
}: {
  data: readonly Record<string, string | number>[]
  xKey: string
  series: readonly (ChartSeries & { as?: SeriesShape })[]
  stacked?: boolean
  height?: number
  /** Height in narrow containers (`< 28rem`); defaults to `Math.min(height, 220)`. */
  mobileHeight?: number
  unit?: ValueUnit
  /** How a value reads in the tooltip; by default as on the axis. */
  format?: (value: number, key: string) => string
  /** Shown by default when there is more than one series. */
  legend?: boolean
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const rootFontPx = useRootFont()
  const config = useMemo<ChartConfig>(
    () =>
      Object.fromEntries(
        series.map((item, index) => [
          item.key,
          { label: item.label, color: item.color ?? chartColor(index) },
        ])
      ),
    [series]
  )
  const print = (value: unknown) =>
    typeof value === "number"
      ? `${unit?.prefix ?? ""}${compact(value)}${unit?.suffix ?? ""}`
      : String(value ?? "")
  // The tooltip names the exact figure; the axis may say "1.2M".
  const exact = (value: unknown) =>
    typeof value === "number"
      ? `${unit?.prefix ?? ""}${num(value)}${unit?.suffix ?? ""}`
      : String(value ?? "")
  const caption = `${summary} ${seriesCaption(
    data,
    xKey,
    series,
    (value, key) => (format ? format(value, key) : exact(value))
  )}`
  const showLegend = legend ?? series.length > 1
  const signature = useMemo(() => {
    const seriesSig = series
      .map((item) => `${item.key}:${item.as ?? "line"}`)
      .join(",")
    const dataSig = data
      .map((row) =>
        [
          String(row[xKey] ?? ""),
          ...series.map((item) => String(row[item.key] ?? "")),
        ].join(":")
      )
      .join("|")
    return `${stacked ? 1 : 0};${seriesSig};${dataSig}`
  }, [data, xKey, series, stacked])
  const shouldAnimate = useChartAnimateOnce(signature, reduced)
  const narrowHeight = mobileHeight ?? Math.min(height, 220)
  const heightStyle = useMemo(
    () =>
      ({
        "--chart-h": `${height}px`,
        "--chart-h-sm": `${narrowHeight}px`,
      }) as React.CSSProperties,
    [height, narrowHeight]
  )
  const initialDimension = useMemo(() => ({ width: 320, height }), [height])
  const hasBars = series.some((s) => s.as === "bar")
  const motion = {
    isAnimationActive: shouldAnimate,
    animationDuration: CHART_ANIMATION_DURATION,
    animationEasing: CHART_ANIMATION_EASING,
  }
  if (data.length === 0) {
    return (
      <figure
        data-slot="series-chart"
        className={cn(
          "@container/chart flex min-w-0 grow flex-col overflow-visible",
          className
        )}
      >
        <figcaption className="sr-only">{caption}</figcaption>
        <div
          aria-hidden
          style={heightStyle}
          className="flex h-(--chart-h-sm) w-full grow items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground @[28rem]/chart:h-(--chart-h)"
        >
          No data
        </div>
      </figure>
    )
  }
  return (
    <figure
      data-slot="series-chart"
      className={cn(
        "@container/chart flex min-w-0 grow flex-col overflow-visible",
        className
      )}
    >
      <figcaption className="sr-only">{caption}</figcaption>
      <ChartContainer
        aria-hidden
        config={config}
        className="aspect-auto h-(--chart-h-sm) w-full grow @[28rem]/chart:h-(--chart-h)"
        style={heightStyle}
        // Its real height before it is measured, so the legend starts in place.
        initialDimension={initialDimension}
      >
        <ComposedChart
          data={data as Record<string, string | number>[]}
          margin={CHART_MARGIN}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} />
          <RowAxis data={data} xKey={xKey} hasBars={hasBars} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={valueAxisWidth(
              data as Record<string, unknown>[],
              series.map((item) => item.key),
              (value) => print(value),
              { stacked, min: 44, rootFontPx }
            )}
            tickFormatter={(value: number) => print(value)}
          />
          <ChartTooltip
            cursor={hasBars ? <BarCursor rows={data.length} /> : LINE_CURSOR}
            content={
              <ChartTooltipContent
                indicator="dot"
                className="min-w-40"
                labelFormatter={(_, payload) =>
                  String(payload?.[0]?.payload?.[xKey] ?? "")
                }
                valueFormatter={(value, key) =>
                  format && typeof value === "number"
                    ? format(value, key)
                    : exact(value)
                }
              />
            }
          />
          {showLegend ? (
            <ChartLegend
              // In the order the series were given, not alphabetical.
              itemSorter={null}
              wrapperStyle={{ left: 0, right: 0, width: "auto" }}
              content={<ChartLegendContent className="flex-wrap" />}
            />
          ) : null}
          {series.map((item) => {
            const color = `var(--color-${item.key})`
            const shape = item.as ?? "line"
            const dot =
              data.length === 1
                ? { r: 3, fill: color, strokeWidth: 0 }
                : false
            if (shape === "bar")
              return (
                <Bar
                  key={item.key}
                  dataKey={item.key}
                  stackId={stacked ? "stack" : undefined}
                  fill={color}
                  maxBarSize={24}
                  radius={stacked ? 0 : BAR_RADIUS}
                  {...motion}
                />
              )
            if (shape === "area")
              return (
                <Area
                  key={item.key}
                  dataKey={item.key}
                  type="monotone"
                  stackId={stacked ? "stack" : undefined}
                  dot={dot}
                  stroke={color}
                  fill={color}
                  strokeWidth={1.5}
                  {...motion}
                />
              )
            return (
              <Line
                key={item.key}
                dataKey={item.key}
                type="monotone"
                dot={dot}
                stroke={color}
                strokeLinecap="round"
                strokeWidth={1.5}
                strokeDasharray={shape === "dashed" ? LINE_DASH : undefined}
                {...motion}
              />
            )
          })}
        </ComposedChart>
      </ChartContainer>
    </figure>
  )
}
