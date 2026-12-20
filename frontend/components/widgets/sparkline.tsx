"use client"

import { useMemo, useSyncExternalStore } from "react"

import { trendCaption } from "@/lib/chart-caption"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"
const reducedMotionMedia = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null
const subscribeReducedMotion = (notify: () => void) => {
  const query = reducedMotionMedia()
  query?.addEventListener("change", notify)
  return () => query?.removeEventListener("change", notify)
}

/** True when the reader asked for less motion: charts then draw at once. */
export function useReducedMotion() {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => reducedMotionMedia()?.matches ?? false,
    () => false
  )
}

const VIEW_W = 112
const PAD = 2

/**
 * Fritsch-Carlson monotone cubic spline (identical math to D3 `curveMonotoneX`
 * used by Recharts `type="monotone"`), keeping the sparkline 100% pure SVG
 * with zero Recharts/ResizeObserver overhead and instant SSR paint.
 */
function buildMonotonePath(
  values: readonly number[],
  width: number,
  height: number
): string {
  const n = values.length
  if (n < 2) return ""
  let min = values[0]
  let max = values[0]
  for (let i = 1; i < n; i++) {
    if (values[i] < min) min = values[i]
    if (values[i] > max) max = values[i]
  }
  const innerW = Math.max(1, width - PAD * 2)
  const innerH = Math.max(1, height - PAD * 2)
  const span = max - min

  const xs = new Array<number>(n)
  const ys = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    xs[i] = PAD + (i / (n - 1)) * innerW
    ys[i] =
      span === 0
        ? height / 2
        : PAD + (1 - (values[i] - min) / span) * innerH
  }

  // Secants between consecutive points
  const d = new Array<number>(n - 1)
  for (let i = 0; i < n - 1; i++) {
    d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i])
  }

  // Tangents (Fritsch-Carlson monotonicity clamp)
  const m = new Array<number>(n)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2
  }
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
    } else {
      const a = m[i] / d[i]
      const b = m[i + 1] / d[i]
      const h = Math.hypot(a, b)
      if (h > 3) {
        const t = 3 / h
        m[i] = t * a * d[i]
        m[i + 1] = t * b * d[i]
      }
    }
  }

  let path = `M${xs[0].toFixed(2)},${ys[0].toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const dx = (xs[i + 1] - xs[i]) / 3
    const cx1 = xs[i] + dx
    const cy1 = ys[i] + m[i] * dx
    const cx2 = xs[i + 1] - dx
    const cy2 = ys[i + 1] - m[i + 1] * dx
    path += `C${cx1.toFixed(2)},${cy1.toFixed(2)},${cx2.toFixed(2)},${cy2.toFixed(2)},${xs[i + 1].toFixed(2)},${ys[i + 1].toFixed(2)}`
  }
  return path
}

/**
 * A trend with no axes: the shape of a figure over time, a thin grey line
 * beside the figure itself. It draws in on first paint (not when the reader
 * prefers reduced motion). The line is hidden from assistive tech; a screen
 * reader hears its shape in words instead (from, to, low and high), after
 * the figure beside it.
 */
export function Sparkline({
  data,
  tone = "neutral",
  height = 40,
  className,
}: {
  data: readonly number[]
  /** `good` and `bad` colour the line; `neutral` is grey. */
  tone?: "neutral" | "good" | "bad"
  /** Height in pixels (sets the wrapper height and SVG coordinate box). */
  height?: number
  className?: string
}) {
  const reduced = useReducedMotion()

  const color =
    tone === "good"
      ? "var(--chart-ok)"
      : tone === "bad"
        ? "var(--chart-danger)"
        : "var(--chart-value)"

  const finite = useMemo(
    () => data.filter((v) => typeof v === "number" && Number.isFinite(v)),
    [data]
  )
  const pathD = useMemo(
    () => buildMonotonePath(finite, VIEW_W, height),
    [finite, height]
  )
  const caption = useMemo(() => trendCaption(data, (v) => num(v)), [data])

  return (
    <div
      data-slot="sparkline-wrap"
      className={cn("relative w-full min-w-0 overflow-hidden", className)}
      style={{ height }}
    >
      <span className="sr-only">{caption}</span>
      <svg
        aria-hidden="true"
        data-slot="sparkline"
        viewBox={`0 0 ${VIEW_W} ${height}`}
        preserveAspectRatio={finite.length === 1 ? "xMidYMid meet" : "none"}
        className="pointer-events-none absolute inset-0 block size-full"
      >
        {finite.length >= 2 ? (
          <path
            d={pathD}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            className={
              reduced ? undefined : "animate-sparkline-draw"
            }
          />
        ) : finite.length === 1 ? (
          <circle
            cx={VIEW_W / 2}
            cy={height / 2}
            r={2}
            fill={color}
          />
        ) : null}
      </svg>
    </div>
  )
}
