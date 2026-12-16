"use client"

import { useMemo, useRef, useState } from "react"
import {
  Area,
  AreaChart,
  CartesianGrid,
  getNiceTickValues,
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
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { seriesCaption } from "@/lib/chart-caption"
import { compact, day, hhmm, num } from "@/lib/format"
import { textWidth } from "@/lib/text-width"

const HOUR = 3_600_000
const DAY = 86_400_000
const CHART_MARGIN = { left: 4, right: 4, top: 8 }
const Y_AXIS_TICK_LOOK = { size: 12 } as const
// Recharts left YAxis places right-aligned tick labels at
// `width - (tickSize + tickMargin)` = `width - 8` even when `tickLine={false}`;
// 4px extra covers font/subpixel variance so labels never clip at x = 0.
const Y_AXIS_TICK_INSET = 12

/**
 * A value axis wide enough for its widest formatted tick, known before the
 * chart draws (no shift): Recharts computes ticks from the data's domain and
 * offsets right-aligned labels 8px inside `width`, so fixed or character-count
 * widths clip wide glyphs and units ("280 ms", "750,000"). `rows` are the
 * points; `keys` the plotted fields (summed per row when stacked).
 */
export function valueAxisWidth(
  rows: readonly Record<string, unknown>[],
  keys: readonly string[],
  print: (value: number) => string,
  { stacked = false, min = 40 }: { stacked?: boolean; min?: number } = {}
) {
  let low = 0
  let high = 0
  for (const row of rows) {
    if (stacked) {
      let pos = 0
      let neg = 0
      for (const key of keys) {
        const value = Number(row[key])
        if (!Number.isFinite(value)) continue
        if (value >= 0) pos += value
        else neg += value
      }
      if (pos > high) high = pos
      if (neg < low) low = neg
    } else {
      for (const key of keys) {
        const value = Number(row[key])
        if (!Number.isFinite(value)) continue
        if (value > high) high = value
        if (value < low) low = value
      }
    }
  }
  const ticks = getNiceTickValues([low, high], 5, true, "adaptive")
  let widest = 0
  for (const tick of ticks) {
    // Measure NBSP at regular space width; textWidth otherwise uses fallback width.
    const label = print(tick).replaceAll("\u00a0", " ")
    const width = textWidth(label, Y_AXIS_TICK_LOOK)
    if (width > widest) widest = width
  }
  return Math.max(min, Math.ceil(widest) + Y_AXIS_TICK_INSET)
}
const X_DOMAIN: [string, string] = ["dataMin", "dataMax"]
const ACTIVE_DOT = { r: 3.5 }

/**
 * Time-axis ticks for a range in epoch ms: evenly spaced, on round UTC
 * hours (1, 2, 3, 4, 6, 12 h) for a range up to about two days, else on
 * UTC midnights (1, 2, 7, 14... days), at most `most` of them. Labels are
 * distinct: hourly ticks read "06:00" and the midnight tick reads the day
 * ("10 Oct"); daily ticks read the day. Every hourly step divides 24, so
 * a midnight in the range is always a tick. `most` comes from the chart's
 * measured width (`useTickBudget`), so the ticks never collide and Recharts
 * draws all of them (`interval={0}`).
 */
export function timeTicks(
  from: number,
  to: number,
  now?: string | number | null,
  most = 8
): { ticks: number[]; label: (t: number) => string } {
  const iso = (t: number) => new Date(t).toISOString()
  const span = to - from
  if (!Number.isFinite(span) || span <= 0)
    return { ticks: Number.isFinite(from) ? [from] : [], label: (t) => hhmm(iso(t)) }
  const hourly = span <= 2 * DAY + HOUR
  const unit = hourly ? HOUR : DAY
  const steps = hourly ? [1, 2, 3, 4, 6, 12, 24] : [1, 2, 7, 14, 28]
  const count =
    steps.find((n) => span / (n * unit) <= most) ??
    Math.ceil(span / (most * DAY))
  const step = count * unit
  // A tick too close to either end would be half cut off by the plot's
  // edge (its label is centred on it): about a third of a tick's room.
  const edge = (0.3 * span) / most
  const ticks: number[] = []
  for (let t = Math.ceil(from / step) * step; t <= to; t += step)
    if (t - from >= edge && to - t >= edge) ticks.push(t)
  const label = (t: number) =>
    !hourly || t % DAY === 0 ? day(iso(t), now) : hhmm(iso(t))
  return { ticks, label }
}

/**
 * How many time ticks fit in the box `ref` points at: the budget for
 * `timeTicks`, one tick per `space` px, at least 2. Before the box is
 * measured (the server render) the budget is 6.
 */
export function useTickBudget(
  ref: React.RefObject<HTMLElement | null>,
  space: number
) {
  const [budget, setBudget] = useState(6)
  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = () => {
      const next = Math.max(2, Math.floor(el.clientWidth / space))
      setBudget((prev) => (prev === next ? prev : next))
    }
    update()
    let raf = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(update)
    })
    observer.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [ref, space])
  return budget
}

/**
 * A time series over hours or days. For per-run history use <BarStrip>.
 *
 * Colour rule: the series that matters is `var(--chart-value)`; context series are
 * greys from the chart scale. More than three series is a table.
 */
export function TimeSeries<T extends { at: string }>({
  data,
  series,
  height = 220,
  stacked = false,
  summary,
  tickFormat,
  labelFormat = (at: string) => at.slice(0, 16).replace("T", " ") + "Z",
}: {
  data: T[]
  series: { key: keyof T & string; label: string; color: string }[]
  height?: number
  stacked?: boolean
  /** What the chart is, read first; the range, latest, high and low of
   *  each series follow it, from the data. */
  summary: string
  /**
   * Axis tick from the ISO `at`. Default: `timeTicks` (round hours with the
   * day at midnight up to two days, else days), evenly spaced.
   */
  tickFormat?: (at: string) => string
  /** Tooltip heading from the ISO `at`. Default "YYYY-MM-DD HH:MMZ". */
  labelFormat?: (at: string) => string
}) {
  const box = useRef<HTMLElement>(null)
  const most = useTickBudget(box, 64)
  const chartData = useMemo(
    () =>
      data
        .map((point) => ({ ...point, _t: Date.parse(point.at) }))
        .filter((point) => Number.isFinite(point._t)),
    [data]
  )
  const config = useMemo(
    () =>
      Object.fromEntries(
        series.map((item) => [
          item.key,
          { label: item.label, color: item.color },
        ])
      ) satisfies ChartConfig,
    [series]
  )

  const axis = useMemo(() => {
    if (chartData.length === 0) return null
    let first = chartData[0]._t
    let last = chartData[0]._t
    for (let i = 1; i < chartData.length; i++) {
      const t = chartData[i]._t
      if (t < first) first = t
      if (t > last) last = t
    }
    // The newest point stands in for "now": the year shows only when it differs.
    return timeTicks(first, last, last, most)
  }, [chartData, most])

  const signature = useMemo(() => {
    const keys = series.map((item) => item.key).join(",")
    const points = chartData
      .map(
        (point) =>
          `${point._t}=${series.map((item) => String(point[item.key] ?? "")).join(":")}`
      )
      .join("|")
    return `${stacked ? 1 : 0};${keys};${points}`
  }, [chartData, series, stacked])
  const shouldAnimate = useChartAnimateOnce(signature)
  const caption = `${summary} ${seriesCaption(
    data,
    "at",
    series,
    (value) => num(value),
    (at) => labelFormat(String(at))
  )}`
  const initialDimension = useMemo(() => ({ width: 320, height }), [height])

  if (!axis) {
    return (
      <figure ref={box}>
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
    <figure ref={box} className="min-w-0 overflow-hidden">
      <figcaption className="sr-only">{caption}</figcaption>
      <ChartContainer
        aria-hidden
        config={config}
        className="aspect-auto w-full"
        style={{ height }}
        // Its real height before it is measured, so the legend starts in place.
        initialDimension={initialDimension}
      >
        {/* The figcaption is the accessible text and the chart is aria-hidden:
            Recharts' keyboard layer would put a focusable svg inside it. */}
        <AreaChart
          data={chartData}
          margin={CHART_MARGIN}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="_t"
            type="number"
            scale="time"
            domain={X_DOMAIN}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={16}
            ticks={tickFormat ? undefined : axis.ticks}
            interval={tickFormat ? "preserveStartEnd" : 0}
            tickFormatter={(value: number) =>
              tickFormat
                ? tickFormat(new Date(value).toISOString())
                : axis.label(value)
            }
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={valueAxisWidth(
              chartData,
              series.map((item) => item.key),
              (value) => compact(value),
              { stacked }
            )}
            tickFormatter={(value: number) => compact(value)}
          />
          <ChartTooltip
            cursor
            content={
              <ChartTooltipContent
                indicator="line"
                labelFormatter={(_, payload) => {
                  const at = payload?.[0]?.payload?.at as string | undefined
                  return at ? labelFormat(at) : ""
                }}
              />
            }
          />
          {series.map((item) => (
            <Area
              key={item.key}
              dataKey={item.key as string}
              type="monotone"
              stackId={stacked ? "stack" : undefined}
              stroke={`var(--color-${item.key})`}
              fill={`var(--color-${item.key})`}
              fillOpacity={0.12}
              strokeWidth={1.5}
              activeDot={ACTIVE_DOT}
              isAnimationActive={shouldAnimate}
              animationDuration={CHART_ANIMATION_DURATION}
              animationEasing={CHART_ANIMATION_EASING}
            />
          ))}
          {series.length > 1 ? (
            // In the order the series were given, not alphabetical.
            <ChartLegend itemSorter={null}
              wrapperStyle={{ left: 0, right: 0, width: "auto" }} content={<ChartLegendContent />} />
          ) : null}
        </AreaChart>
      </ChartContainer>
    </figure>
  )
}
