/*
 * What a screen reader hears for a chart: the caller's one-line `summary`
 * and, after it, the figures in plain words, built from the same data the
 * picture draws. The picture itself stays aria-hidden.
 *
 *   seriesCaption(rows, "at", [{ key: "rps", label: "Requests" }], print)
 *   // "From 00:00 to 23:00, 24 points. Requests: latest 1,204, high 2,310
 *   //  at 14:00, low 310 at 03:00."
 */

import { plural } from "@/lib/format"

type Row = Readonly<Record<string, unknown>>

const pointsOf = (n: number) => plural(n, "point")

/** One series' figures: latest, high and low (with where they fall). */
export function seriesCaption(
  rows: readonly Row[],
  xKey: string,
  series: readonly { key: string; label: string }[],
  print: (value: number, key: string) => string,
  xLabel: (x: unknown) => string = (x) => String(x ?? "")
): string {
  if (rows.length === 0) return "No data."
  const first = xLabel(rows[0][xKey])
  const last = xLabel(rows[rows.length - 1][xKey])
  const points = pointsOf(rows.length)
  const span =
    rows.length === 1
      ? `At ${first}, ${points}.`
      : `From ${first} to ${last}, ${points}.`
  const parts = series.map((item) => {
    let high: { v: number; at: unknown } | null = null
    let low: { v: number; at: unknown } | null = null
    let latest: number | null = null
    for (const row of rows) {
      const v = Number(row[item.key])
      if (
        row[item.key] === null ||
        row[item.key] === undefined ||
        !Number.isFinite(v)
      )
        continue
      latest = v
      if (!high || v > high.v) high = { v, at: row[xKey] }
      if (!low || v < low.v) low = { v, at: row[xKey] }
    }
    if (latest === null || !high || !low) return `${item.label}: no values.`
    const say = (v: number) => print(v, item.key)
    if (high.v === low.v) return `${item.label}: ${say(latest)} throughout.`
    return `${item.label}: latest ${say(latest)}, high ${say(high.v)} at ${xLabel(high.at)}, low ${say(low.v)} at ${xLabel(low.at)}.`
  })
  return [span, ...parts].join(" ")
}

/** A whole and its parts: "Runs: 1,234. Passed 900 (73%), Failed 34 (3%)." */
export function partsCaption(
  parts: readonly { label: string; value: number }[],
  print: (value: number) => string,
  share: (ratio: number) => string,
  totalLabel = "Total"
): string {
  const shown = parts.filter(
    (part) => Number.isFinite(part.value) && part.value > 0
  )
  const total = shown.reduce((sum, part) => sum + part.value, 0)
  if (total <= 0 || shown.length === 0) return `${totalLabel}: none.`
  const list = shown
    .map(
      (part) =>
        `${part.label} ${print(part.value)} (${share(part.value / total)})`
    )
    .join(", ")
  return `${totalLabel}: ${print(total)}. ${list}.`
}

/** A trend's shape in words: "Trend over 8 points: from 3 to 12, low 3, high 12." */
export function trendCaption(
  values: readonly number[],
  print: (value: number) => string
): string {
  const finite = values.filter((v) => Number.isFinite(v))
  if (finite.length === 0) return "Trend: no data."
  const lo = Math.min(...finite)
  const hi = Math.max(...finite)
  const first = finite[0]
  const last = finite[finite.length - 1]
  const points = pointsOf(finite.length)
  return `Trend over ${points}: from ${print(first)} to ${print(last)}, low ${print(lo)}, high ${print(hi)}.`
}
