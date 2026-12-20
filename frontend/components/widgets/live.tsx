"use client"

import { useEffect, useMemo, useRef, useState } from "react"

import { TONE_DOT } from "@/components/kit/status-badge"
import { useReducedMotion } from "@/components/widgets/sparkline"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { decimal } from "@/lib/format"
import { cn } from "@/lib/utils"

// Exact cubic-bezier(0.22, 1, 0.36, 1) easing curve (Ashy Motion Budget).
function easeAshy(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const x1 = 0.22
  const y1 = 1
  const x2 = 0.36
  const y2 = 1
  const sampleX = (u: number) =>
    ((1 - 3 * x2 + 3 * x1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u
  const sampleY = (u: number) =>
    ((1 - 3 * y2 + 3 * y1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u
  const slopeX = (u: number) =>
    (3 * (1 - 3 * x2 + 3 * x1) * u + 2 * (3 * x2 - 6 * x1)) * u + 3 * x1
  let u = t
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - t
    if (Math.abs(err) < 1e-5) break
    const d = slopeX(u)
    if (Math.abs(d) < 1e-6) break
    u = Math.max(0, Math.min(1, u - err / d))
  }
  return sampleY(u)
}

/**
 * "Live": a dot that pulses while data is arriving. The pulse stops under
 * reduced motion; the word stays. `paused` greys it ("Paused").
 */
export function LiveDot({
  paused = false,
  className,
}: {
  paused?: boolean
  className?: string
}) {
  return (
    <span
      data-slot="live-dot"
      className={cn(
        "inline-flex items-center gap-2 text-xs text-muted-foreground",
        className
      )}
    >
      <span aria-hidden className="relative flex size-2">
        {paused ? null : (
          <span
            className={cn(
              "absolute inline-flex size-full animate-ping rounded-full opacity-75 motion-reduce:hidden",
              TONE_DOT.ok
            )}
          />
        )}
        <span
          className={cn(
            "relative inline-flex size-2 rounded-full",
            paused ? TONE_DOT.neutral : TONE_DOT.ok
          )}
        />
      </span>
      {paused ? "Paused" : "Live"}
    </span>
  )
}

/**
 * A figure that counts to its new value instead of jumping (about half a
 * second, easing out). Under reduced motion it jumps. Assistive tech reads
 * the settled value only, not every step.
 */
export function TickerNumber({
  value,
  places = 0,
  className,
}: {
  value: number
  /** Decimal places to print. */
  places?: number
  className?: string
}) {
  const reduced = useReducedMotion()
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  const immediate =
    reduced || !Number.isFinite(value) || !Number.isFinite(shown)
  if (immediate && !Object.is(shown, value)) {
    setShown(value)
  }
  useEffect(() => {
    // Under reduced motion, non-finite values, or when the figure hasn't moved
    // (including first mount), nothing is stepped: skip the rAF loop.
    if (
      reduced ||
      Object.is(from.current, value) ||
      !Number.isFinite(value) ||
      !Number.isFinite(from.current)
    ) {
      from.current = value
      return
    }
    const start = from.current
    let began: number | null = null
    let frame = 0
    const tick = (now: number) => {
      if (began === null) began = now
      const t = Math.max(0, Math.min(1, (now - began) / 500))
      const eased = easeAshy(t)
      const next = t >= 1 ? value : start + (value - start) * eased
      from.current = next
      setShown(next)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, reduced])
  const print = (n: number) => decimal(n, places)
  return (
    <span data-slot="ticker-number" className={cn("tabular-nums", className)}>
      <span aria-hidden>{print(immediate ? value : shown)}</span>
      <span className="sr-only">{print(value)}</span>
    </span>
  )
}

/** Default trailing window of bars rendered by `PulseBars`. */
export const PULSE_BARS_MAX = 60
/** Maximum polyline points rendered by `Waveform` before bucket downsampling. */
export const WAVEFORM_MAX_POINTS = 200

/** Largest finite sample in `values`, or `fallback` when none is finite. */
function maxFinite(values: readonly number[], fallback: number): number {
  let hi = -Infinity
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (Number.isFinite(v) && v > hi) hi = v
  }
  return hi === -Infinity ? fallback : hi
}

/** Lowest and highest finite samples in `values`, or `null` when none is finite. */
function minMaxFinite(
  values: readonly number[]
): { low: number; high: number } | null {
  let low = Infinity
  let high = -Infinity
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (!Number.isFinite(v)) continue
    if (v < low) low = v
    if (v > high) high = v
  }
  return low === Infinity ? null : { low, high }
}

/** The row moved one place left: all but its newest reading were there before. */
function movedOn(before: readonly number[], after: readonly number[]) {
  if (before.length !== after.length || before.length < 2) return false
  // Only the newest bar changed: it grew where it stands.
  if (before.slice(0, -1).every((value, i) => Object.is(value, after[i])))
    return false
  return before.slice(1).every((value, i) => Object.is(value, after[i]))
}

/**
 * The last few readings as bars, newest on the right: activity per minute,
 * requests per second. A zero reading leaves a tick on the baseline, red
 * unless `quietZero` (nothing happened, and that is fine); the highest
 * readings are drawn in full ink. The ink is the quiet grey of the kit's own
 * meters: the figure beside it is what leads. When a reading arrives the row slides one
 * place left and the bars keep their heights; a newest reading still being
 * taken grows in place (neither moves under reduced motion). `summary` is
 * read in place of it.
 */
export function PulseBars({
  values,
  max,
  maxBars = PULSE_BARS_MAX,
  quietZero = false,
  summary,
  className,
}: {
  values: readonly number[]
  /** The top of the scale; by default the highest reading. */
  max?: number
  /** Maximum trailing bars rendered (default 60) so large series stay bounded. */
  maxBars?: number
  /** Zero is no alarm (nothing failed): its tick is grey, not red. */
  quietZero?: boolean
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const row = useRef<HTMLDivElement>(null)
  const cap = Math.max(
    1,
    Number.isFinite(maxBars) ? Math.floor(maxBars) : PULSE_BARS_MAX
  )
  const visible = useMemo(
    () => (values.length > cap ? values.slice(-cap) : values),
    [values, cap]
  )
  // Each bar is known by its place in the whole run, so it stays the same
  // element as the row moves. `first` counts the readings that have left.
  const [run, setRun] = useState<{
    values: readonly number[]
    first: number
    left?: number
  }>({ values: visible, first: 0 })
  if (run.values !== visible) {
    setRun(
      movedOn(run.values, visible)
        ? { values: visible, first: run.first + 1, left: run.values[0] }
        : { ...run, values: visible }
    )
  }
  const { first, left } = run
  const safeCount = Math.max(1, visible.length)
  const resolvedMax =
    max !== undefined && Number.isFinite(max) ? max : maxFinite(visible, 0)
  const top = resolvedMax > 0 ? resolvedMax : 1
  // One bar and its gap (gap-0.5), as a share of the row.
  const place = `(100% + 0.125rem) / ${safeCount}`

  useIsomorphicLayoutEffect(() => {
    if (visible.length === 0 || first === 0 || reduced) return
    const slide = row.current?.animate?.(
      [{ transform: `translateX(calc(${place}))` }, { transform: "none" }],
      { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    )
    return () => slide?.cancel()
  }, [visible.length, first, reduced, place])

  if (visible.length === 0) {
    return (
      <div
        role="img"
        aria-label={summary}
        data-slot="pulse-bars"
        className={cn(
          "flex h-36 items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground",
          className
        )}
      >
        <span aria-hidden>No data</span>
      </div>
    )
  }

  const bar = (value: number) => {
    const safeValue = Number.isFinite(value) ? value : 0
    const pct = Math.min(1, Math.max(0, safeValue / top)) * 100
    return (
      <div
        className={cn(
          "w-full origin-bottom rounded-xs transition-[height,background-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          safeValue === 0
            ? quietZero
              ? "bg-track"
              : "bg-chart-danger"
            : safeValue >= top * 0.8
              ? "bg-chart-1"
              : "bg-chart-2"
        )}
        style={{ height: `max(2px, ${pct}%)` }}
      />
    )
  }
  return (
    <div
      role="img"
      aria-label={summary}
      data-slot="pulse-bars"
      className={cn("h-36 overflow-x-clip", className)}
    >
      <div
        ref={row}
        aria-hidden
        className="relative flex h-full items-end justify-end gap-0.5"
      >
        {/* The reading that just left, so it slides out instead of vanishing. */}
        {left === undefined ? null : (
          <div
            className="absolute inset-y-0 right-full mr-0.5 flex items-end"
            style={{ width: `max(2px, calc(${place} - 0.125rem))` }}
          >
            {bar(left)}
          </div>
        )}
        {visible.map((value, index) => (
          <div
            key={first + index}
            data-slot="pulse-bar"
            className="relative flex h-full min-w-0.5 flex-1 items-end"
          >
            {bar(value)}
          </div>
        ))}
      </div>
    </div>
  )
}

function downsampleWaveform(
  values: readonly number[],
  maxPoints = WAVEFORM_MAX_POINTS
): number[] {
  if (values.length <= maxPoints) return values as number[]
  const out = new Array<number>(maxPoints)
  const step = values.length / maxPoints
  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor(i * step)
    const end = Math.max(start + 1, Math.floor((i + 1) * step))
    let sum = 0
    for (let j = start; j < end; j++) sum += values[j]
    out[i] = sum / (end - start)
  }
  return out
}

function computeWaveformYs(
  values: readonly number[],
  lowBound?: number,
  highBound?: number
): number[] {
  if (values.length === 0) return []
  const finite: number[] = []
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (Number.isFinite(v)) finite.push(v)
  }
  const bounds = minMaxFinite(finite)
  if (!bounds) return []
  const low =
    lowBound !== undefined && Number.isFinite(lowBound) ? lowBound : bounds.low
  const high =
    highBound !== undefined && Number.isFinite(highBound)
      ? highBound
      : bounds.high
  const sampled = downsampleWaveform(finite, WAVEFORM_MAX_POINTS)
  if (high <= low) return sampled.map(() => 50)
  const span = high - low
  return sampled.map(
    (value) => 100 - ((Math.min(high, Math.max(low, value)) - low) / span) * 100
  )
}

function sameNumbers(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function waveformPoints(ys: readonly number[]) {
  if (ys.length === 1) {
    const y = ys[0].toFixed(2)
    return `0.00,${y} 100.00,${y}`
  }
  const step = ys.length > 1 ? 100 / (ys.length - 1) : 100
  return ys
    .map((y, index) => `${(index * step).toFixed(2)},${y.toFixed(2)}`)
    .join(" ")
}

/**
 * A signal as a moving line: latency, load, a heartbeat. The newest reading
 * is on the right and the line redraws as readings arrive. The quiet grey by
 * default; `tone` for a signal in a state. `summary` is read in place of it.
 */
export function Waveform({
  values,
  domain,
  tone = "neutral",
  summary,
  className,
}: {
  values: readonly number[]
  /** The scale's bottom and top; by default the readings' own. */
  domain?: readonly [number, number]
  tone?: "neutral" | "ok" | "warn" | "info" | "danger"
  summary: string
  className?: string
}) {
  const reduced = useReducedMotion()
  const lowBound = domain?.[0]
  const highBound = domain?.[1]
  const targetYs = useMemo(
    () => computeWaveformYs(values, lowBound, highBound),
    [values, lowBound, highBound]
  )
  const [shownYs, setShownYs] = useState<number[]>(targetYs)
  const currentYs = useRef<number[]>(targetYs)
  if (
    (reduced || shownYs.length !== targetYs.length) &&
    !sameNumbers(shownYs, targetYs)
  ) {
    setShownYs(targetYs)
  }
  useEffect(() => {
    if (
      targetYs.length === 0 ||
      reduced ||
      currentYs.current.length !== targetYs.length ||
      sameNumbers(currentYs.current, targetYs)
    ) {
      currentYs.current = targetYs
      return
    }
    const startYs = currentYs.current
    let began: number | null = null
    let frame = 0
    const tick = (now: number) => {
      if (began === null) began = now
      const t = Math.max(0, Math.min(1, (now - began) / 300))
      const eased = easeAshy(t)
      const next =
        t >= 1
          ? targetYs
          : targetYs.map((end, i) => startYs[i] + (end - startYs[i]) * eased)
      currentYs.current = next
      setShownYs(next)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [targetYs, reduced])
  if (targetYs.length === 0) {
    return (
      <div
        role="img"
        aria-label={summary}
        data-slot="waveform"
        className={cn(
          "flex h-16 w-full items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground",
          className
        )}
      >
        <span aria-hidden>No data</span>
      </div>
    )
  }
  const points = waveformPoints(reduced ? targetYs : shownYs)
  return (
    <svg
      role="img"
      aria-label={summary}
      data-slot="waveform"
      viewBox="0 -4 100 108"
      preserveAspectRatio="none"
      className={cn(
        "h-16 w-full transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        tone === "ok"
          ? "text-chart-ok"
          : tone === "warn"
            ? "text-chart-warn"
            : tone === "info"
              ? "text-chart-info"
              : tone === "danger"
                ? "text-chart-danger"
                : "text-chart-value",
        className
      )}
    >
      <line
        x1="0"
        x2="100"
        y1="50"
        y2="50"
        stroke="var(--border)"
        strokeWidth="1"
        strokeDasharray="2 3"
        vectorEffect="non-scaling-stroke"
      />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
