"use client"

import { useMemo, useRef, useState } from "react"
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
  ChartKey,
  type ChartSeries,
  type ValueUnit,
} from "@/components/widgets/chart-card"
import {
  donutRows,
  FOLDED_TOOLTIP_CAP,
  FoldedBreakdown,
  FoldedKeyLabel,
  ringFigure,
  ringFigureOffsets,
  type DonutRow,
} from "@/components/widgets/donut-chart"
import { useReducedMotion } from "@/components/widgets/sparkline"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useRootFont } from "@/hooks/use-root-font"
import { partsCaption } from "@/lib/chart-caption"
import { compact, isCompacted, num, share } from "@/lib/format"
import { cn } from "@/lib/utils"

const EMPTY = [{ key: "none", value: 1, fill: "var(--track)" }]
const GAUGE_MARGIN = { top: 0, right: 0, bottom: 0, left: 0 }

/**
 * A total split into a few states, as a half ring (the donut's chunks): the total in the middle,
 * what it counts under it, and the states listed below with their figures.
 * For two to four states (approved / pending / rejected).
 */
export function GaugeChart({
  parts,
  caption = "Total",
  unit,
  summary,
  className,
}: {
  parts: readonly (ChartSeries & { value: number })[]
  /** Under the total: what it counts. */
  caption?: string
  unit?: ValueUnit
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const scale = useRootFont() / 16
  const wrapRef = useRef<HTMLDivElement>(null)
  const [boxWidth, setBoxWidth] = useState(280)

  useIsomorphicLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const next = Math.round(el.getBoundingClientRect().width)
      if (next > 0) setBoxWidth(next)
    }
    update()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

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
    () => rows.map((r) => `${r.key}:${r.value}`).join("|"),
    [rows]
  )
  const shouldAnimate = useChartAnimateOnce(signature, reduced)
  const outerRadius = Math.max(56, Math.min(108 * scale, Math.floor((boxWidth - 8) / 2)))
  const innerRadius = Math.round(outerRadius * 0.78)
  const cy = outerRadius + 4
  const chartHeight = outerRadius + 8
  const initialDimension = useMemo(
    () => ({ width: Math.max(120, boxWidth), height: chartHeight }),
    [boxWidth, chartHeight]
  )
  return (
    <figure
      data-slot="gauge-chart"
      className={cn("m-auto flex w-full max-w-80 flex-col gap-3", className)}
    >
      <figcaption className="sr-only">
        {summary} {partsCaption(rows, exact, share, caption)}
      </figcaption>
      <div ref={wrapRef} className="w-full" style={{ height: chartHeight }}>
        <ChartContainer
          aria-hidden
          config={config}
          initialDimension={initialDimension}
          className="aspect-auto h-full w-full"
        >
          <PieChart accessibilityLayer={false} cy={cy} margin={GAUGE_MARGIN}>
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
              cy={cy}
              startAngle={180}
              endAngle={0}
              innerRadius={innerRadius}
              outerRadius={outerRadius}
              paddingAngle={rows.length > 1 ? 3 : 0}
              cornerRadius={6}
              minAngle={3}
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
                  const centerY = viewBox.cy ?? cy
                  const totalText = print(total)
                  const offsets = ringFigureOffsets(totalText, outerRadius / scale)
                  return (
                    <text x={viewBox.cx} y={centerY} textAnchor="middle">
                      <tspan
                        x={viewBox.cx}
                        y={centerY + offsets.gaugeFigure * scale}
                        className={ringFigure(totalText, outerRadius / scale)}
                      >
                        {totalText}
                      </tspan>
                      <tspan
                        x={viewBox.cx}
                        y={centerY + offsets.gaugeLabel * scale}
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
      </div>
      {rows.length > 0 ? (
        <ChartKey
          items={rows.map((part) => ({
            key: part.key,
            label: part.foldedParts?.length ? (
              <FoldedKeyLabel row={part} exact={exact} />
            ) : (
              part.label
            ),
            color: part.fill,
            value: print(part.value),
            exact: isCompacted(part.value) ? exact(part.value) : undefined,
            share: total ? share(part.value / total) : undefined,
          }))}
        />
      ) : null}
    </figure>
  )
}
