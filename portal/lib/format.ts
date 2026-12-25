/**
 * The kit's one formatter for numbers, sizes, durations and times. Every
 * screen formats through it, so a panel has one thousands separator, one
 * duration shape and one way of writing a timestamp.
 *
 * - Missing is "—": every helper returns DASH for null, undefined and NaN,
 *   so "unknown" never renders as zero or as "NaN". Minus is U+2212.
 * - Numbers follow `ashyMeta.numbers` (lib/ashy-meta.ts): the locale and the
 *   thousands separator. Default en-US: `2,870`. A locale's own digits
 *   count as digits everywhere, and its minus is never lost.
 * - Words around a project's own: `plural` counts a noun, `inSentence` puts a
 *   label into a sentence.
 * - Time is UTC, always with its date in tables: `3 Nov 09:05`. Every
 *   relative helper takes `now` (a snapshot from the server or a ticking
 *   clock), so server and client render the same text during hydration.
 */

import { ashyMeta, type AshyMeta } from "@/lib/ashy-meta"

export const DASH = "—"

// Any locale's digits (`\p{Nd}`), not only 0 to 9.
const HAS_DIGIT = /\p{Nd}/u
const WORD_HYPHEN = /[\p{L}]-[\p{L}\p{Nd}_]|[\p{L}\p{Nd}_]-[\p{L}]/u

/**
 * Whether a displayed value should wear `tabular-nums`: finite numbers, or
 * strings with digits and no word-hyphen (so slugs like "item-018" or
 * "tier-1" never get widened hyphens, while "-23.8%", "1,395", "32 active",
 * "10 / 14", "05 Dec 11:54", "1d ago", and "47%" align).
 */
export function isNumericValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "string") return false
  return HAS_DIGIT.test(value) && !WORD_HYPHEN.test(value)
}

type Maybe<T> = T | null | undefined
type NumberConfig = AshyMeta["numbers"]

const missing = (value: Maybe<number>): value is null | undefined =>
  value === null || value === undefined || Number.isNaN(value)

const infinity = (value: number) => (value > 0 ? "∞" : "−∞")

const NUMBER_FORMAT_CACHE_MAX = 64
const numberFormatCache = new Map<string, Intl.NumberFormat>()

function getNumberFormat(
  locale: string,
  options: Intl.NumberFormatOptions
): Intl.NumberFormat {
  const keys = Object.keys(options).sort() as (keyof Intl.NumberFormatOptions)[]
  const key =
    keys.length === 0
      ? locale
      : `${locale}|${keys.map((k) => `${k}=${String(options[k])}`).join("&")}`
  const cached = numberFormatCache.get(key)
  if (cached) return cached
  const formatter = new Intl.NumberFormat(locale, options)
  if (numberFormatCache.size >= NUMBER_FORMAT_CACHE_MAX) {
    const firstKey = numberFormatCache.keys().next().value
    if (firstKey !== undefined) numberFormatCache.delete(firstKey)
  }
  numberFormatCache.set(key, formatter)
  return formatter
}

const digitsOf = (parts: Intl.NumberFormatPart[]) =>
  parts
    .filter((p) => p.type === "integer" || p.type === "fraction")
    .map((p) => p.value)
    .join("")

/**
 * The formatter under every number helper: the configured locale, its
 * grouping (or the configured separator), U+2212 for minus, and never "-0".
 * Pass `numbers` to format for a config other than the panel's (tests).
 */
export function formatNumber(
  value: number,
  options: Intl.NumberFormatOptions = {},
  numbers: NumberConfig = ashyMeta.numbers
): string {
  const format = getNumberFormat(numbers.locale, options)
  const parts = format.formatToParts(value)
  // A tiny negative that rounds to zero is zero, not "−0": its digits are the
  // ones the locale writes for 0.
  const zero =
    parts.some((p) => p.type === "minusSign") &&
    digitsOf(parts) === digitsOf(format.formatToParts(0))
  return parts
    .filter((p) => !zero || p.type !== "minusSign")
    .map((p, i, shown) =>
      p.type === "minusSign"
        ? // The direction marks beside it (fa, ar) stay. No line ends between
          // the minus and a currency sign (word joiner).
          p.value.replace(/[-−]/, "−") +
          (shown[i + 1]?.type === "currency" ? "\u2060" : "")
        : p.type === "group" && numbers.groupSeparator !== null
          ? numbers.groupSeparator
          : p.value
    )
    .join("")
}

/** 2870 → "2,870" (en-US); 0.5 → "0.5"; at most `maxPlaces` decimals. */
export function num(value: Maybe<number>, maxPlaces = 2): string {
  if (missing(value)) return DASH
  if (!Number.isFinite(value)) return infinity(value)
  return formatNumber(value, { maximumFractionDigits: maxPlaces })
}

/** Exactly `places` decimals: 0.5 → "0.5", 2 → "2.0". */
export function decimal(value: Maybe<number>, places = 1): string {
  if (missing(value)) return DASH
  if (!Number.isFinite(value)) return infinity(value)
  return formatNumber(value, {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  })
}

/** A ratio (0.42), not a percentage (42): "42.0%". */
export function percent(ratio: Maybe<number>, places = 1): string {
  if (missing(ratio) || !Number.isFinite(ratio)) return DASH
  return `${decimal(ratio * 100, places)}%`
}

/**
 * A part's share of a whole in whole percent: 0.42 → "42%". A part that is
 * there but rounds to nothing reads "<1%", never "0%" (and one just short of
 * the whole ">99%", never "100%").
 */
export function share(ratio: Maybe<number>): string {
  if (missing(ratio) || !Number.isFinite(ratio)) return DASH
  if (ratio > 0 && ratio < 0.005) return "<1%"
  if (ratio < 1 && ratio >= 0.995) return ">99%"
  return percent(ratio, 0)
}

/** 0.123 → "0.12×": a ratio read as "times the usual". */
export function ratio(value: Maybe<number>, places = 2): string {
  if (missing(value)) return DASH
  if (!Number.isFinite(value)) return "∞×"
  return `${decimal(value, places)}×`
}

/** From here up a number a reader sees is compact ("1.2M"); below, full digits. */
export const COMPACT_FROM = 1_000_000

/** Whether `compact` abbreviates this value (so its exact form belongs on hover). */
export function isCompacted(value: Maybe<number>): value is number {
  return (
    !missing(value) && Number.isFinite(value) && Math.abs(value) >= COMPACT_FROM
  )
}

/**
 * The one way a reader sees a big number, anywhere outside an input (tables,
 * KPIs, strips, charts, phone lines): from 1,000,000 up compact, "1.2M",
 * "143M", "4.5B"; below, full digits with separators, "999,999", "12,000".
 * When it abbreviates, put the exact number (`num`) on hover and in the
 * accessible name: `<BigNumber>` (components/kit/stat) does both.
 */
export function compact(value: Maybe<number>, maxPlaces = 2): string {
  if (missing(value)) return DASH
  if (!Number.isFinite(value)) return infinity(value)
  if (!isCompacted(value)) return num(value, maxPlaces)
  return formatNumber(value, {
    notation: "compact",
    maximumFractionDigits: 1,
  })
}

/** The no-break space between a number and its unit: "111 ms" never wraps. */
export const NBSP = "\u00a0"

/**
 * A number with its unit, joined by a no-break space so the two never split
 * across lines or axis ticks: withUnit(111, "ms") → "111 ms",
 * withUnit(1240.5, "Mbit/s") → "1,240.5 Mbit/s". Missing → "—".
 */
export function withUnit(
  value: Maybe<number>,
  unit: string,
  maxPlaces = 2
): string {
  if (missing(value)) return DASH
  return `${num(value, maxPlaces)}${NBSP}${unit}`
}

/**
 * Money, always two decimals so a column of amounts lines up:
 * money(1240.5) → "€1,240.50", money(310) → "€310.00". The currency is an
 * ISO 4217 code (default EUR); the symbol and its side come from the locale.
 */
export function money(value: Maybe<number>, currency = "EUR"): string {
  if (missing(value)) return DASH
  if (!Number.isFinite(value)) return infinity(value)
  return formatNumber(value, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/** Both forms of what is counted: `{ one: "policy", other: "policies" }`. */
export type NounForms = { one: string; other: string }

/**
 * What a project's rows are called, wherever the kit counts them. A bare word
 * is the singular and gets an s ("rule"). Where that is not its plural
 * (policy, series, match, person) give both forms; one constant serves the
 * table (`selectionNoun`), its toasts (`bulkResult`) and `plural`.
 */
export type Noun = string | NounForms

/** The noun's form for `n`, without the number: nounFor(1, "rule") → "rule". */
export function nounFor(n: number, noun: Noun): string {
  if (typeof noun === "string") return n === 1 ? noun : `${noun}s`
  return n === 1 ? noun.one : noun.other
}

/**
 * The same for the `noun` of a list (`CappedList`, `OverflowList`), where a
 * bare word is the plural already ("tags"). Without `n`, the plural.
 */
export function listNoun(noun: string | NounForms, n?: number): string {
  if (typeof noun === "string") return noun
  return n === 1 ? noun.one : noun.other
}

/**
 * A count in a sentence: plural(3, "rule") → "3 rules",
 * plural(3, { one: "policy", other: "policies" }) → "3 policies". The two
 * forms can be two arguments too: plural(3, "series", "series").
 */
export function plural(n: number, noun: Noun, many?: string): string {
  const word =
    many !== undefined && typeof noun === "string"
      ? nounFor(n, { one: noun, other: many })
      : nounFor(n, noun)
  return `${num(n)} ${word}`
}

/**
 * A label inside a sentence: "Dry run" → "dry run" ("Could not dry run",
 * "Enter dry run..."). Only the first letter changes, and not that of an
 * acronym or a name with capitals or a digit inside: "API key", "SLA",
 * "GitHub token", "S3 bucket" stay. On its own, as a title or at the start
 * of a sentence, a label is printed as it is.
 */
export function inSentence(label: string): string {
  return label.replace(/^\p{Lu}(?!\p{Nd}|\S*\p{Lu})/u, (letter) =>
    letter.toLowerCase()
  )
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"]

/** 1536 → "1.5 KB" (binary units, one decimal under 100; a no-break space). */
export function bytes(
  value: Maybe<number>,
  numbers: NumberConfig = ashyMeta.numbers
): string {
  if (missing(value) || !Number.isFinite(value)) return DASH
  let size = Math.abs(value)
  let unit = 0
  while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
    size /= 1024
    unit++
  }
  // Round first, then promote: 1023.95 KB must read "1.0 MB", not "1024.0 KB".
  let places = unit === 0 ? 0 : size >= 100 ? 0 : 1
  let shown = Number(size.toFixed(places))
  if (shown >= 1024 && unit < BYTE_UNITS.length - 1) {
    shown = Number((shown / 1024).toFixed(1))
    places = 1
    unit++
  }
  // Normalize -0 (e.g. -0.0001 rounding to 0 B) to plain 0.
  const signed = value < 0 && shown !== 0 ? -shown : shown
  const formatted = formatNumber(
    signed,
    {
      minimumFractionDigits: places,
      maximumFractionDigits: places,
      useGrouping: false,
    },
    numbers
  )
  return `${formatted}${NBSP}${BYTE_UNITS[unit]}`
}

const pad = (n: number) => String(n).padStart(2, "0")

/**
 * Seconds → "2d 03h", "1h 07m", "4m 12s", "45s": two units at most, the
 * second one zero-padded so a column of durations lines up.
 */
export function dur(seconds: Maybe<number>): string {
  if (missing(seconds) || !Number.isFinite(seconds)) return DASH
  const total = Math.max(0, Math.round(seconds))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (d) return `${d}d ${pad(h)}h`
  if (h) return `${h}h ${pad(m)}m`
  if (m) return `${m}m ${pad(s)}s`
  return `${s}s`
}

/** A lag in minutes → "+0m", "+12m", "+1h 05m", "−3m". */
export function lag(minutes: Maybe<number>): string {
  if (missing(minutes) || !Number.isFinite(minutes)) return DASH
  const abs = Math.round(Math.abs(minutes))
  const sign = minutes < 0 && abs > 0 ? "−" : "+"
  const h = Math.floor(abs / 60)
  return `${sign}${h ? `${h}h ${pad(abs % 60)}m` : `${abs}m`}`
}

/** Seconds → a schedule's period: "15m", "2h", "1d". */
export function interval(seconds: Maybe<number>): string {
  if (missing(seconds) || !Number.isFinite(seconds) || seconds <= 0) return DASH
  if (seconds % 86400 === 0) return `${seconds / 86400}d`
  if (seconds % 3600 === 0) return `${seconds / 3600}h`
  if (seconds % 60 === 0) return `${seconds / 60}m`
  return `${Math.round(seconds)}s`
}

// ── Time (UTC) ─────────────────────────────────────────────────────────────

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

/** "2026-11-03": a day with no time of its own. */
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/
/** "2026-11-03T09:05": a date-time field's value, which names no zone. */
const NO_ZONE = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

// A time with no zone is UTC, like every other: the browser would read it as
// its own local time, and print another one than the server did.
const parse = (iso: Maybe<string>): Date | null => {
  if (!iso) return null
  const date = new Date(NO_ZONE.test(iso) ? `${iso}Z` : iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * `now` as epoch ms; NaN when missing or unparseable. Never Date.now(): a
 * render that read the clock would disagree with its hydration. Relative
 * helpers print "—" for a NaN `now`; `day` and `slot` then show the year.
 */
const nowMs = (now: Maybe<string | number>): number =>
  typeof now === "number" ? now : now ? Date.parse(now) : Number.NaN

/** "2026-11-03": the UTC day of a timestamp ("" when missing or invalid). */
export function utcDay(iso: Maybe<string | number>): string {
  if (iso === null || iso === undefined) return ""
  if (typeof iso === "number") {
    if (!Number.isFinite(iso)) return ""
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10)
  }
  const date = parse(iso)
  return date ? date.toISOString().slice(0, 10) : ""
}

/** "09:05" (UTC): a time of day on its own (slot labels, "at 03:00"). */
export function hhmm(iso: Maybe<string>): string {
  const date = parse(iso)
  return date ? date.toISOString().slice(11, 16) : DASH
}

/** "03 Nov" (UTC), with the year when it is not `now`'s (or `now` is unknown). */
export function day(iso: Maybe<string>, now?: Maybe<string | number>): string {
  const date = parse(iso)
  if (!date) return DASH
  const base = `${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]}`
  const year = new Date(nowMs(now)).getUTCFullYear()
  return date.getUTCFullYear() === year
    ? base
    : `${base} ${date.getUTCFullYear()}`
}

/**
 * A date as a reader sees it, anywhere outside an input: "03 Nov 09:05" (UTC;
 * the year only when it is not `now`'s). Always date and time, so a bare
 * "23:00" never reads as a duration. A date that has no time ("2026-11-03")
 * is "03 Nov": no midnight is made up. Pair it with `fullStamp` in a `title`.
 */
export function slot(iso: Maybe<string>, now: Maybe<string | number>): string {
  if (!parse(iso)) return DASH
  return iso && DAY_ONLY.test(iso)
    ? day(iso, now)
    : `${day(iso, now)} ${hhmm(iso)}`
}

/**
 * "2026-11-03 09:05:00Z": the exact form an operator matches against logs,
 * for tooltips and copy. `"minute"` gives "2026-11-03 09:05Z" for a time
 * known only to the minute (printing ":00" would claim a precision nobody
 * measured), and a date with no time stays "2026-11-03".
 */
export function fullStamp(
  iso: Maybe<string>,
  precision: "second" | "minute" = "second"
): string {
  const date = parse(iso)
  if (!date) return DASH
  if (iso && DAY_ONLY.test(iso)) return iso
  return (
    date
      .toISOString()
      .slice(0, precision === "minute" ? 16 : 19)
      .replace("T", " ") + "Z"
  )
}

/**
 * The kit's one range of days (UTC), day first and compact; the ends may come
 * in either order. The year shows where `day` would show it (not `now`'s, or
 * no `now`): "10–18 Nov", "28 Oct – 04 Nov", "28 Dec 2026 – 04 Jan 2027".
 * One day, or no end: that day ("03 Nov"). No start → "—".
 */
export function dayRange(
  from: Maybe<string>,
  to: Maybe<string>,
  now?: Maybe<string | number>
): string {
  const a = parse(from)
  const b = parse(to)
  if (!a) return DASH
  if (!b || day(from, now) === day(to, now)) return day(from, now)
  const [start, end, startIso, endIso] =
    a <= b ? [a, b, from, to] : [b, a, to, from]
  if (start.getUTCFullYear() !== end.getUTCFullYear())
    return `${day(startIso, now)} – ${day(endIso, now)}`
  if (start.getUTCMonth() !== end.getUTCMonth())
    return `${day(startIso, endIso)} – ${day(endIso, now)}`
  return `${pad(start.getUTCDate())}–${day(endIso, now)}`
}

/**
 * "just now", "4m ago", "2h ago", "3d ago", "in 12m": the same unit letters
 * as `dur` ("4m 12s"), so a page has one way to write a span of time.
 * "never" when missing; "—" when `now` is missing or unparseable (useNow:
 * null until the page has a clock). From `AGO_MAX_DAYS` away it is the date
 * instead (`day`): "03 Nov", "01 Jan 1999".
 */
export const AGO_MAX_DAYS = 30

export function ago(iso: Maybe<string>, now: Maybe<string | number>): string {
  const date = parse(iso)
  if (!date) return "never"
  const at = nowMs(now)
  if (!Number.isFinite(at)) return DASH
  const seconds = Math.round((at - date.getTime()) / 1000)
  const future = seconds < 0
  const s = Math.abs(seconds)
  if (s < 30) return "just now"
  // Past AGO_MAX_DAYS a count of days reads worse than the date it stands
  // for ("10201d ago"): show the day ("03 Nov", with the year when not now's).
  if (s >= AGO_MAX_DAYS * 86400) return day(iso, now)
  const text =
    s < 3600
      ? `${Math.max(1, Math.round(s / 60))}m`
      : s < 86400
        ? `${Math.round(s / 3600)}h`
        : `${Math.round(s / 86400)}d`
  return future ? `in ${text}` : `${text} ago`
}

/** A due time: "in 4m", "in 2h"; "due" once it has passed. */
export function until(iso: Maybe<string>, now: Maybe<string | number>): string {
  const date = parse(iso)
  if (!date) return DASH
  const at = nowMs(now)
  if (!Number.isFinite(at)) return DASH
  const ahead = date.getTime() - at
  if (ahead <= 0) return "due"
  return ahead < 30_000 ? "in under a minute" : ago(iso, now)
}
