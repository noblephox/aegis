"use client"

import { useMemo } from "react"
import { Label, Pie, PieChart } from "recharts"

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
  chartColor,
  ChartKey,
  type ChartSeries,
  type ValueUnit,
} from "@/components/widgets/chart-card"
import { ringFigure } from "@/components/widgets/donut-chart"
import { useReducedMotion } from "@/components/widgets/sparkline"
import { partsCaption } from "@/lib/chart-caption"
import { compact, num, percent } from "@/lib/format"
import { cn } from "@/lib/utils"

const EMPTY = [{ key: "none", value: 1, fill: "var(--color-track)" }]
const INITIAL_DIMENSION = { width: 320, height: 176 }

/**
 * A total split into a few states, as a half ring (the donut's chunks): the total in the middle,
 * what it counts under it, and the states listed below with their figures.
 * For two to four states (approved / pending / rejected).
 */
export function GaugeChart({
  parts,
  caption,
  unit,
  summary,
  className,
}: {
  parts: readonly (ChartSeries & { value: number })[]
  /** Under the total: what it counts. */
  caption: string
  unit?: ValueUnit
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const print = (value: number) =>
    `${unit?.prefix ?? ""}${compact(value)}${unit?.suffix ?? ""}`
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  const rows = useMemo(
    () =>
      parts
        // Coloured first, so a part keeps its colour when another is empty.
        .map((part, index) => ({
          ...part,
          fill: part.color ?? chartColor(index),
        }))
        .filter((part) => part.value > 0),
    [parts]
  )
  const config = useMemo<ChartConfig>(
    () =>
      Object.fromEntries(
        rows.map((row) => [row.key, { label: row.label, color: row.fill }])
      ),
    [rows]
  )
  const signature = useMemo(
    () => rows.map((r) => `${r.key}:${r.value}`).join("|"),
    [rows]
  )
  const shouldAnimate = useChartAnimateOnce(signature, reduced)
  return (
    <figure
      data-slot="gauge-chart"
      className={cn("m-auto flex w-full max-w-80 flex-col gap-4", className)}
    >
      <figcaption className="sr-only">
        {summary}{" "}
        {partsCaption(
          parts,
          (value) => `${unit?.prefix ?? ""}${num(value)}${unit?.suffix ?? ""}`,
          (ratio) => percent(ratio, 0),
          caption
        )}
      </figcaption>
      <ChartContainer
        aria-hidden
        config={config}
        initialDimension={INITIAL_DIMENSION}
        className="aspect-auto h-44 w-full"
      >
        <PieChart accessibilityLayer={false} cy="80%">
          <ChartTooltip
            cursor={false}
            active={rows.length === 0 ? false : undefined}
            content={
              <ChartTooltipContent
                hideLabel
                nameKey="key"
                className="min-w-40"
                valueFormatter={(value) =>
                  typeof value === "number" ? print(value) : String(value)
                }
              />
            }
          />
          <Pie
            key={rows.length > 0 ? "filled" : "empty"}
            data={rows.length ? rows : EMPTY}
            dataKey="value"
            nameKey="key"
            cy="80%"
            startAngle={180}
            endAngle={0}
            innerRadius={86}
            outerRadius={110}
            paddingAngle={rows.length > 1 ? 3 : 0}
            cornerRadius={6}
            stroke="none"
            // The ring is decorative (the key below it is the text): no tab stop.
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
                return (
                  <text x={viewBox.cx} y={cy} textAnchor="middle">
                    <tspan
                      x={viewBox.cx}
                      y={cy - 32}
                      className={ringFigure(print(total))}
                    >
                      {print(total)}
                    </tspan>
                    <tspan
                      x={viewBox.cx}
                      y={cy - 8}
                      className="fill-muted-foreground text-xs"
                    >
                      {caption}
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
          items={rows.map((part) => ({
            key: part.key,
            label: part.label,
            color: part.fill,
            value: print(part.value),
            share: total ? percent(part.value / total, 0) : undefined,
          }))}
        />
      ) : null}
    </figure>
  )
}
