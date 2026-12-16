import { describe, expect, it, vi } from "vitest"

import {
  ago,
  bytes,
  compact,
  day,
  dayRange,
  decimal,
  dur,
  formatNumber,
  fullStamp,
  hhmm,
  interval,
  lag,
  money,
  num,
  percent,
  plural,
  ratio,
  slot,
  until,
  utcDay,
  withUnit,
} from "@/lib/format"

const NOW = Date.parse("2026-10-10T12:00:00Z")
const before = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()

describe("format: numbers", () => {
  it("keeps unknown apart from zero", () => {
    expect(num(0)).toBe("0")
    expect(num(null)).toBe("—")
    expect(percent(0)).toBe("0.0%")
    expect(percent(undefined)).toBe("—")
    expect(dur(0)).toBe("0s")
    expect(dur(null)).toBe("—")
    expect(ago(null, NOW)).toBe("never")
  })

  it("never prints NaN, a hyphen minus or a negative zero", () => {
    expect(num(Number.NaN)).toBe("—")
    expect(compact(Number.NaN)).toBe("—")
    expect(bytes(Number.NaN)).toBe("—")
    expect(bytes(-0.0001)).toBe("0\u00a0B")
    expect(bytes(-0)).toBe("0\u00a0B")
    expect(interval(Number.NaN)).toBe("—")
    expect(interval(0)).toBe("—")
    expect(decimal(-0.01)).toBe("0.0")
    expect(num(-5)).toBe("−5")
    expect(dur(Number.NEGATIVE_INFINITY)).toBe("—")
  })

  it("groups thousands the en-US way by default", () => {
    expect(num(2870)).toBe("2,870")
    expect(num(1284903)).toBe("1,284,903")
    expect(num(0.123456)).toBe("0.12")
    expect(decimal(1234.5, 2)).toBe("1,234.50")
    expect(compact(1_284_903)).toBe("1.3M")
  })

  it("takes the locale and the separator from the config", () => {
    const thin = { locale: "en-US", groupSeparator: " " }
    expect(formatNumber(2870, {}, thin)).toBe("2 870")
    expect(formatNumber(-2870, {}, thin)).toBe("−2 870")
    const de = { locale: "de-DE", groupSeparator: null }
    expect(formatNumber(1234.5, { minimumFractionDigits: 1 }, de)).toBe(
      "1.234,5"
    )
    expect(bytes(1536, de)).toBe("1,5\u00a0KB")
  })

  it("caches Intl.NumberFormat instances for repeated locale/options", () => {
    const spy = vi.spyOn(Intl, "NumberFormat")
    const fr = { locale: "fr-FR", groupSeparator: null }
    const opts: Intl.NumberFormatOptions = {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }
    formatNumber(10.5, opts, fr)
    formatNumber(20.5, opts, fr)
    formatNumber(30.5, opts, fr)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it("formats ratios, plurals and sizes", () => {
    expect(ratio(0.123)).toBe("0.12×")
    expect(plural(1, "series", "series")).toBe("1 series")
    expect(plural(3, "run")).toBe("3 runs")
    expect(bytes(512)).toBe("512\u00a0B")
    expect(bytes(1023.95)).toBe("1.0\u00a0KB")
    expect(bytes(1048570)).toBe("1.0\u00a0MB")
    expect(bytes(73400320)).toBe("70.0\u00a0MB")
    expect(bytes(-2048)).toBe("−2.0\u00a0KB")
  })

  it("keeps a number and its unit together, and money to two places", () => {
    expect(withUnit(111, "ms")).toBe("111\u00a0ms")
    expect(withUnit(2000, "Mbit/s")).toBe("2,000\u00a0Mbit/s")
    expect(withUnit(null, "ms")).toBe("—")
    expect(money(1240.5)).toBe("€1,240.50")
    expect(money(310)).toBe("€310.00")
    expect(money(undefined)).toBe("—")
  })
})

describe("format: durations", () => {
  it("two units at most, the second zero-padded", () => {
    expect(dur(9)).toBe("9s")
    expect(dur(252)).toBe("4m 12s")
    expect(dur(4020)).toBe("1h 07m")
    expect(dur(2 * 86400 + 3 * 3600)).toBe("2d 03h")
    expect(lag(0)).toBe("+0m")
    expect(lag(-0.1)).toBe("+0m")
    expect(lag(-12)).toBe("−12m")
    expect(lag(65)).toBe("+1h 05m")
    expect(lag(Number.POSITIVE_INFINITY)).toBe("—")
    expect(lag(Number.NEGATIVE_INFINITY)).toBe("—")
    expect(lag(Number.NaN)).toBe("—")
    expect(interval(21600)).toBe("6h")
    expect(interval(90)).toBe("90s")
  })
})

describe("format: time", () => {
  it("is UTC and relative to the given now, not the browser clock", () => {
    const now = "2026-11-03T12:00:00Z"
    expect(slot("2026-11-03T09:05:00Z", now)).toBe("03 Nov 09:05")
    expect(slot("2025-12-31T23:00:00Z", now)).toBe("31 Dec 2025 23:00")
    expect(day("2026-11-03T09:05:00Z", now)).toBe("03 Nov")
    // A date with no time gets no midnight, and a time with no zone is UTC.
    expect(slot("2026-11-03", now)).toBe("03 Nov")
    expect(fullStamp("2026-11-03")).toBe("2026-11-03")
    expect(slot("2026-11-03T09:05", now)).toBe("03 Nov 09:05")
    expect(hhmm("2026-11-03T09:05:00Z")).toBe("09:05")
    expect(utcDay("2026-11-03T23:59:00Z")).toBe("2026-11-03")
    // One range shape, also for timestamps: the year only where it differs.
    expect(dayRange("2026-10-18T00:00:00Z", "2026-11-16T00:00:00Z", now)).toBe(
      "18 Oct – 16 Nov"
    )
    expect(dayRange("2026-11-16T08:00:00Z", "2026-11-10T00:00:00Z", now)).toBe(
      "10–16 Nov"
    )
    expect(dayRange("2026-11-03T01:00:00Z", "2026-11-03T22:00:00Z", now)).toBe(
      "03 Nov"
    )
    expect(dayRange(null, "2026-11-03", now)).toBe("—")
    expect(ago("2026-11-03T11:56:00Z", now)).toBe("4m ago")
    expect(ago("2026-11-03T14:00:00Z", now)).toBe("in 2h")
  })

  it("guards utcDay against NaN, Infinity, and out-of-range timestamps", () => {
    expect(utcDay(Number.NaN)).toBe("")
    expect(utcDay(Number.POSITIVE_INFINITY)).toBe("")
    expect(utcDay(Number.NEGATIVE_INFINITY)).toBe("")
    expect(utcDay(1e20)).toBe("")
    expect(utcDay(Date.parse("2026-11-03T23:59:00Z"))).toBe("2026-11-03")
  })

  it("relative and absolute forms against a fixed clock", () => {
    expect(ago(before(312), NOW)).toBe("5m ago")
    expect(ago(before(2), NOW)).toBe("just now")
    // Past 30 days a day count reads worse than the date: "10201d ago" was one.
    expect(ago(before(29 * 86400), NOW)).toBe("29d ago")
    expect(ago("1999-01-01T00:00:00Z", NOW)).toBe("01 Jan 1999")
    expect(ago("2031-06-30T00:00:00Z", NOW)).toBe("30 Jun 2031")
    expect(until(before(-250), NOW)).toBe("in 4m")
    expect(until(before(-10), NOW)).toBe("in under a minute")
    expect(until(before(5), NOW)).toBe("due")
    expect(fullStamp("2026-10-10T12:00:00Z")).toBe("2026-10-10 12:00:00Z")
    expect(fullStamp("2026-10-10T12:00:00Z", "minute")).toBe(
      "2026-10-10 12:00Z"
    )
    expect(fullStamp("not a date")).toBe("—")
  })
})
