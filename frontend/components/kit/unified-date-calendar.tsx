"use client"

import { useEffect, useMemo, useState, type RefObject } from "react"
import { CheckIcon } from "lucide-react"
import type { DateRange, Matcher } from "react-day-picker"

import {
  dayToFocus,
  diffDaysInclusive,
  formatDay,
} from "@/components/kit/date-field-days"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { cn } from "@/lib/utils"

export type CalendarQuickAction = {
  label: string
  active?: boolean
  disabled?: boolean
  /** Month to jump to when clicked. */
  focusMonth?: Date
  onSelect: () => void
}

type SharedProps = {
  open?: boolean
  openSeq?: number
  popup: RefObject<HTMLDivElement | null>
  defaultMonth: Date
  startMonth?: Date
  endMonth?: Date
  disabled: Matcher[]
  today: Date
  presets: readonly CalendarQuickAction[]
  canApply: boolean
  onApply: () => void
}

type SingleCalendarProps = SharedProps & {
  mode: "single"
  selected: Date | undefined
  onSelectDay: (date: Date | undefined) => void
}

type RangeCalendarProps = SharedProps & {
  mode: "range"
  selected: DateRange | undefined
  pickingEnd: boolean
  minDays?: number
  maxDays?: number
  onSelectRange: (range: DateRange | undefined, triggerDate?: Date) => void
}

export type UnifiedDateCalendarProps = SingleCalendarProps | RangeCalendarProps

/**
 * Shared single-month calendar widget used by both `DateField` (`mode="single"`)
 * and `DateRangeField` (`mode="range"`):
 * - Left `136px` sidemenu rail on `sm+` (compact horizontal wrapping strip
 *   below the grid on mobile): quick actions pinned top, hairline divider +
 *   `Apply` pinned bottom.
 * - Right `294px` single-month calendar grid (`solid-muted` range tiles,
 *   double-arrow year/month header, Monday start, fixed 6 weeks, live hover
 *   range preview, and live `minDays` / `maxDays` end-date enforcement).
 */
export default function UnifiedDateCalendar(props: UnifiedDateCalendarProps) {
  const {
    open,
    openSeq,
    popup,
    defaultMonth,
    startMonth,
    endMonth,
    disabled,
    today,
    presets,
    canApply,
    onApply,
  } = props

  const [monthNav, setMonthNav] = useState<{
    month: Date
    dir: -1 | 0 | 1
    seq: number
  }>(() => ({ month: defaultMonth, dir: 0, seq: 0 }))
  const [hoverDate, setHoverDate] = useState<Date | undefined>(undefined)
  const [seenOpenSeq, setSeenOpenSeq] = useState(openSeq)
  const [seenOpen, setSeenOpen] = useState(open)

  // Reset navigated month and range-preview hover only when reopening
  // (never during the 150ms exit fade so the closing panel does not snap).
  if (
    (openSeq !== undefined && openSeq !== seenOpenSeq) ||
    (open === true && seenOpen === false)
  ) {
    if (openSeq !== seenOpenSeq) setSeenOpenSeq(openSeq)
    if (open !== seenOpen) setSeenOpen(open)
    setMonthNav({ month: defaultMonth, dir: 0, seq: 0 })
    setHoverDate(undefined)
  } else if (open !== seenOpen) {
    setSeenOpen(open)
  }

  const handleMonthChange = (next: Date) => {
    setMonthNav((prev) => {
      const prevIdx = prev.month.getFullYear() * 12 + prev.month.getMonth()
      const nextIdx = next.getFullYear() * 12 + next.getMonth()
      if (prevIdx === nextIdx) return prev
      return {
        month: next,
        dir: nextIdx > prevIdx ? 1 : -1,
        seq: prev.seq + 1,
      }
    })
  }

  useEffect(() => {
    if (open === false) return
    const root = popup.current
    if (
      root &&
      (!root.contains(document.activeElement) ||
        document.activeElement === root)
    ) {
      dayToFocus(root)?.focus({ preventScroll: true })
    }
  }, [popup, open, openSeq])

  const rangeFrom = props.mode === "range" ? props.selected?.from : undefined
  const pickingEnd = props.mode === "range" && props.pickingEnd
  const minDays = props.mode === "range" ? props.minDays : undefined
  const maxDays = props.mode === "range" ? props.maxDays : undefined

  const effectiveDisabled = useMemo<Matcher[]>(() => {
    if (!pickingEnd || !rangeFrom || (!minDays && !maxDays)) return disabled
    const fromIso = formatDay(rangeFrom)
    const spanMatcher: Matcher = (date: Date) => {
      // Keep the picked start day enabled so clicking it does not disable
      // the currently focused button and drop focus to document.body.
      if (formatDay(date) === fromIso) return false
      const span = diffDaysInclusive(rangeFrom, date)
      if (minDays !== undefined && span < minDays) return true
      if (maxDays !== undefined && span > maxDays) return true
      return false
    }
    return [...disabled, spanMatcher]
  }, [disabled, pickingEnd, rangeFrom, minDays, maxDays])

  const rangePreviewMatcher = useMemo<Matcher | undefined>(() => {
    if (!pickingEnd || !rangeFrom || !hoverDate) return undefined
    const span = diffDaysInclusive(rangeFrom, hoverDate)
    if (minDays !== undefined && span < minDays) return undefined
    if (maxDays !== undefined && span > maxDays) return undefined
    const [lo, hi] =
      rangeFrom <= hoverDate ? [rangeFrom, hoverDate] : [hoverDate, rangeFrom]
    const fromIso = formatDay(rangeFrom)
    return (date: Date) =>
      date >= lo && date <= hi && formatDay(date) !== fromIso
  }, [pickingEnd, rangeFrom, hoverDate, minDays, maxDays])

  return (
    <div
      data-slot="unified-calendar"
      data-mode={props.mode}
      className="flex flex-col items-stretch overflow-clip rounded-[inherit] sm:flex-row"
    >
      {/* Sidemenu rail: left column on sm+, compact horizontal strip + Apply footer below grid on phones */}
      <div
        data-slot="calendar-rail"
        className="order-2 flex w-[294px] shrink-0 flex-col gap-1.5 border-t border-border bg-overlay-band p-2 max-sm:pointer-coarse:w-[322px] sm:order-1 sm:w-[136px] sm:gap-2 sm:border-t-0 sm:border-r"
      >
        <div
          data-slot="calendar-presets"
          className="flex flex-row flex-wrap gap-1 pointer-coarse:gap-1 sm:flex-col sm:flex-nowrap sm:gap-0.5 sm:pointer-coarse:gap-1"
        >
          {presets.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              variant="ghost"
              disabled={preset.disabled}
              aria-pressed={preset.active || undefined}
              onClick={() => {
                preset.onSelect()
                if (preset.focusMonth) {
                  handleMonthChange(
                    new Date(
                      preset.focusMonth.getFullYear(),
                      preset.focusMonth.getMonth(),
                      1
                    )
                  )
                }
              }}
              className={cn(
                "h-7 w-auto justify-center rounded-sm px-2 text-sm font-normal text-muted-foreground not-disabled:not-aria-disabled:hover:text-foreground pointer-coarse:h-10 pointer-coarse:min-w-10 sm:h-8 sm:w-full sm:justify-between sm:pointer-coarse:h-10",
                preset.active && "font-medium text-foreground"
              )}
            >
              <span className="truncate">{preset.label}</span>
              {preset.active ? (
                <CheckIcon
                  className="hidden size-3.5 shrink-0 text-foreground sm:block"
                  aria-hidden
                />
              ) : null}
            </Button>
          ))}
        </div>

        <div className="flex flex-col gap-1.5 sm:mt-auto">
          {pickingEnd ? (
            <p className="animate-in fade-in-0 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] px-1 text-center text-xs leading-4 text-muted-foreground sm:text-left">
              Pick end date
            </p>
          ) : null}
          <div
            data-slot="calendar-actions"
            className="flex flex-col gap-1 border-t border-border pt-1.5 sm:pt-2"
          >
            <Button
              type="button"
              variant="default"
              disabled={!canApply}
              onClick={onApply}
              className="h-7 w-full rounded-sm text-sm pointer-coarse:h-10 sm:h-8 sm:pointer-coarse:h-10"
            >
              Apply
            </Button>
          </div>
        </div>
      </div>

      {/* Single-month calendar grid */}
      <div
        data-picking-end={pickingEnd || undefined}
        className="order-1 w-[294px] shrink-0 overflow-x-clip pointer-coarse:w-[322px] sm:order-2"
        onMouseLeave={() => {
          if (hoverDate) setHoverDate(undefined)
        }}
      >
        {props.mode === "single" ? (
          <Calendar
            mode="single"
            required
            numberOfMonths={1}
            captionLayout="label"
            navStyle="double"
            fixedWeeks
            weekStartsOn={1}
            month={monthNav.month}
            onMonthChange={handleMonthChange}
            monthTransition={{ seq: monthNav.seq, dir: monthNav.dir }}
            selected={props.selected}
            startMonth={startMonth}
            endMonth={endMonth}
            disabled={effectiveDisabled}
            today={today}
            onSelect={(date) => props.onSelectDay(date)}
          />
        ) : (
          <Calendar
            mode="range"
            numberOfMonths={1}
            captionLayout="label"
            navStyle="double"
            fixedWeeks
            weekStartsOn={1}
            month={monthNav.month}
            onMonthChange={handleMonthChange}
            monthTransition={{ seq: monthNav.seq, dir: monthNav.dir }}
            selected={props.selected}
            startMonth={startMonth}
            endMonth={endMonth}
            disabled={effectiveDisabled}
            today={today}
            modifiers={
              rangePreviewMatcher
                ? { range_preview: rangePreviewMatcher }
                : undefined
            }
            onDayMouseEnter={(day, modifiers) => {
              if (!pickingEnd) return
              setHoverDate(modifiers.disabled ? undefined : day)
            }}
            onSelect={(range, triggerDate) => {
              setHoverDate(undefined)
              props.onSelectRange(range, triggerDate)
            }}
          />
        )}
      </div>
    </div>
  )
}
