"use client"

import { useMemo } from "react"
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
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
import { valueAxisWidth } from "@/components/kit/time-series"
import { seriesCaption } from "@/lib/chart-caption"
import { compact, num } from "@/lib/format"
import { cn } from "@/lib/utils"

export type SeriesShape = "line" | "dashed" | "area" | "bar"

const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0]
const CHART_MARGIN = { top: 8, right: 4, bottom: 0, left: 0 }
const BAR_CURSOR = { fill: "var(--state-hover)" }
const LINE_CURSOR = { stroke: "var(--chart-cursor)", strokeWidth: 1 }

/**
 * Figures over categories or time: any mix of lines, dashed lines, areas and
 * bars on one axis (a `ComposedChart`). `data` is one row per x position;
 * each series reads its `key` from the row and `xKey` names the label.
 * Bars stack when `stacked`. It draws in on load (not under reduced motion).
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
  unit?: ValueUnit
  /** How a value reads in the tooltip; by default as on the axis. */
  format?: (value: number, key: string) => string
  /** Shown by default when there is more than one series. */
  legend?: boolean
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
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
        className={cn("min-w-0 overflow-hidden", className)}
      >
        <figcaption className="sr-only">{caption}</figcaption>
        <div
          aria-hidden
          style={{ height }}
          className="flex w-full items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground"
        >
          No data
        </div>
      </figure>
    )
  }
  return (
    <figure
      data-slot="series-chart"
      className={cn("min-w-0 overflow-hidden", className)}
    >
      <figcaption className="sr-only">{caption}</figcaption>
      <ChartContainer
        aria-hidden
        config={config}
        className="aspect-auto w-full"
        style={{ height }}
        // Its real height before it is measured, so the legend starts in place.
        initialDimension={initialDimension}
      >
        <ComposedChart
          data={data as Record<string, string | number>[]}
          margin={CHART_MARGIN}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey={xKey}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={8}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={valueAxisWidth(
              data as Record<string, unknown>[],
              series.map((item) => item.key),
              (value) => print(value),
              { stacked, min: 44 }
            )}
            tickFormatter={(value: number) => print(value)}
          />
          <ChartTooltip
            cursor={hasBars ? BAR_CURSOR : LINE_CURSOR}
            content={
              <ChartTooltipContent
                indicator="dot"
                className="min-w-40"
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
                  stroke={color}
                  fill={color}
                  fillOpacity={0.12}
                  strokeWidth={1.5}
                  {...motion}
                />
              )
            return (
              <Line
                key={item.key}
                dataKey={item.key}
                type="monotone"
                dot={false}
                stroke={color}
                strokeLinecap="round"
                strokeWidth={1.5}
                strokeDasharray={shape === "dashed" ? "4 4" : undefined}
                {...motion}
              />
            )
          })}
        </ComposedChart>
      </ChartContainer>
    </figure>
  )
}
