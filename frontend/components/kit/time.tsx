"use client"

import { useNow } from "@/components/kit/ashy-context"
import { ago, day, fullStamp, slot } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * A UTC timestamp as the panel prints it, with the exact ISO in a tooltip.
 * Every date a reader sees outside an input goes through it, in the text's
 * own font (no `font-mono`): tables, definition lists, cards. A date inside a
 * string (a chart's axis, a summary) uses `slot` or `day` from lib/format,
 * which read the same.
 *
 * - `slot` (default): "03 Nov 09:05", always date and time (one shape per
 *   column); a date that has no time ("2026-11-03") is "03 Nov";
 * - `ago`: "4m ago" against the panel's `now` (AshyProvider), for what
 *   changed lately;
 * - `day`: "03 Nov", when the time does not matter;
 * - `stamp`: "2026-11-03 09:05:00Z", only where it is matched against a log:
 *   elsewhere the tooltip has it.
 *
 * Missing → "—" (or `empty`). `precision: "minute"` for a time known only to
 * the minute (a source that drops seconds): the tooltip then reads "09:05Z (to the
 * minute)", not ":00Z", so it says the seconds are unknown.
 */
export function Time({
  iso,
  mode = "slot",
  empty = "—",
  className,
  precision = "second",
}: {
  iso: string | null | undefined
  mode?: "slot" | "ago" | "day" | "stamp"
  empty?: string
  className?: string
  precision?: "second" | "minute"
}) {
  const now = useNow()
  if (!iso || Number.isNaN(Date.parse(iso)))
    return (
      <span className={cn("text-muted-foreground", className)}>{empty}</span>
    )
  const text =
    mode === "ago"
      ? ago(iso, now)
      : mode === "day"
        ? day(iso, now)
        : mode === "stamp"
          ? fullStamp(iso, precision)
          : slot(iso, now)
  const full =
    precision === "minute"
      ? `${fullStamp(iso, precision)} (to the minute)`
      : fullStamp(iso, precision)
  return (
    <time
      dateTime={iso}
      // The exact time, unless that is what is already shown.
      title={full === text ? undefined : full}
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {text}
    </time>
  )
}

/** "4m ago" against the panel's `now`. Shorthand for `<Time mode="ago">`. */
export function RelativeTime(props: {
  iso: string | null | undefined
  empty?: string
  className?: string
}) {
  return <Time {...props} mode="ago" empty={props.empty ?? "never"} />
}
