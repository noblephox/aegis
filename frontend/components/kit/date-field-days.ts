// Day strings, date-limit helpers, presets, and focus helpers shared by
// DateField, DateRangeField, and UnifiedDateCalendar without pulling
// react-day-picker into the field triggers' bundle.

export type DateDirection = "any" | "past" | "future"

export type SingleDatePreset = {
  label: string
  date: (today: Date) => Date
}

export type DateRangePreset = {
  label: string
  /** Returns `[from, to]` dates given `today`. */
  range: (today: Date) => [Date, Date]
}

/** "2026-11-03" (UTC) ↔ the calendar's local-midnight Date of that day. */
export function parseDay(value: string | null | undefined): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value ?? "")
  if (!m) return undefined
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  )
    return undefined
  return date
}

export function formatDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addDays(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta)
}

/** Inclusive calendar-day count between two local-midnight Dates (same day = 1). */
export function diffDaysInclusive(a: Date, b: Date): number {
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())
  return Math.round(Math.abs(utcB - utcA) / 86_400_000) + 1
}

export function clampDate(date: Date, min?: Date, max?: Date): Date {
  if (min && date < min) return min
  if (max && date > max) return max
  return date
}

/**
 * Resolves effective `[minDate, maxDate]` bounds by combining explicit
 * `min` / `max` ISO strings with `direction` (`"past"` caps at `today`,
 * `"future"` floors at `today`).
 */
export function resolveDateBounds({
  min,
  max,
  direction = "any",
  todayDate,
}: {
  min?: string
  max?: string
  direction?: DateDirection
  todayDate: Date
}): { minDate?: Date; maxDate?: Date } {
  const explicitMin = parseDay(min)
  const explicitMax = parseDay(max)

  let minDate = explicitMin
  let maxDate = explicitMax

  if (direction === "future") {
    minDate = !minDate || todayDate > minDate ? todayDate : minDate
  } else if (direction === "past") {
    maxDate = !maxDate || todayDate < maxDate ? todayDate : maxDate
  }

  return { minDate, maxDate }
}

export function isDateOutOfBounds(
  date: Date,
  minDate?: Date,
  maxDate?: Date
): boolean {
  return Boolean((minDate && date < minDate) || (maxDate && date > maxDate))
}

/** Default single-date quick actions balanced to fill the left rail cleanly. */
export function defaultSinglePresets(
  direction: DateDirection = "any"
): readonly SingleDatePreset[] {
  if (direction === "past") {
    return [
      { label: "Today", date: (t) => t },
      { label: "Yesterday", date: (t) => addDays(t, -1) },
      { label: "3 days ago", date: (t) => addDays(t, -3) },
      { label: "7 days ago", date: (t) => addDays(t, -7) },
      { label: "30 days ago", date: (t) => addDays(t, -30) },
      {
        label: "Month start",
        date: (t) => new Date(t.getFullYear(), t.getMonth(), 1),
      },
    ]
  }
  if (direction === "future") {
    return [
      { label: "Today", date: (t) => t },
      { label: "Tomorrow", date: (t) => addDays(t, 1) },
      { label: "In 3 days", date: (t) => addDays(t, 3) },
      { label: "In 7 days", date: (t) => addDays(t, 7) },
      { label: "In 30 days", date: (t) => addDays(t, 30) },
      {
        label: "Month end",
        date: (t) => new Date(t.getFullYear(), t.getMonth() + 1, 0),
      },
    ]
  }
  return [
    { label: "Yesterday", date: (t) => addDays(t, -1) },
    { label: "Today", date: (t) => t },
    { label: "Tomorrow", date: (t) => addDays(t, 1) },
    { label: "7 days ago", date: (t) => addDays(t, -7) },
    { label: "In 7 days", date: (t) => addDays(t, 7) },
    { label: "In 30 days", date: (t) => addDays(t, 30) },
  ]
}

/**
 * Default date-range quick actions (`ops-full` + `Today` & `Last 14d` to balance the rail).
 * The field holds whole days, so a label counts days, today among them: "Last 2d" is yesterday and today.
 */
export function defaultRangePresets(
  direction: DateDirection = "any"
): readonly DateRangePreset[] {
  if (direction === "future") {
    return [
      { label: "Today", range: (t) => [t, t] },
      { label: "Next 2d", range: (t) => [t, addDays(t, 1)] },
      { label: "Next 7d", range: (t) => [t, addDays(t, 6)] },
      { label: "Next 14d", range: (t) => [t, addDays(t, 13)] },
      { label: "Next 30d", range: (t) => [t, addDays(t, 29)] },
      {
        label: "This month",
        range: (t) => [t, new Date(t.getFullYear(), t.getMonth() + 1, 0)],
      },
    ]
  }
  return [
    { label: "Today", range: (t) => [t, t] },
    { label: "Last 2d", range: (t) => [addDays(t, -1), t] },
    { label: "Last 7d", range: (t) => [addDays(t, -6), t] },
    { label: "Last 14d", range: (t) => [addDays(t, -13), t] },
    { label: "Last 30d", range: (t) => [addDays(t, -29), t] },
    {
      label: "This month",
      range: (t) => [
        new Date(t.getFullYear(), t.getMonth(), 1),
        direction === "past"
          ? t
          : new Date(t.getFullYear(), t.getMonth() + 1, 0),
      ],
    },
  ]
}

const ENABLED = ':not([disabled]):not([aria-disabled="true"])'

/** The picked enabled day's button, else enabled today's, else the first enabled day (or button). */
export function dayToFocus(popup: HTMLElement | null): HTMLElement | null {
  if (!popup) return null
  return (
    popup.querySelector<HTMLElement>(
      `[data-selected-single=true]${ENABLED}, [data-range-start=true]${ENABLED}`
    ) ??
    popup.querySelector<HTMLElement>(`[data-range-end=true]${ENABLED}`) ??
    popup.querySelector<HTMLElement>(
      `button[data-today=true]${ENABLED}, [data-today] button${ENABLED}, .rdp-today button${ENABLED}`
    ) ??
    popup.querySelector<HTMLElement>(
      `td:not(.rdp-outside) [data-day]${ENABLED}`
    ) ??
    popup.querySelector<HTMLElement>(`[data-day]${ENABLED}`) ??
    popup.querySelector<HTMLElement>(`button${ENABLED}`)
  )
}
