"use client"

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { CalendarIcon, ChevronDownIcon } from "lucide-react"
import type { DateRange } from "react-day-picker"

import {
  DATE_FIELD_CAP,
  dateFieldCap,
  DateField,
  LazyUnifiedCalendar,
  loadUnifiedCalendar,
  longestDayLength,
  useDatePopoverLayout,
} from "@/components/kit/date-field"
import {
  clampDate,
  dayToFocus,
  defaultRangePresets,
  diffDaysInclusive,
  formatDay,
  isDateOutOfBounds,
  parseDay,
  resolveDateBounds,
  type DateDirection,
  type DateRangePreset,
} from "@/components/kit/date-field-days"
import { filterTriggerClass, useFilterField } from "@/components/kit/filter-context"
import { ClearButton } from "@/components/kit/search-input"
import { useNow } from "@/components/kit/ashy-context"
import type { CalendarQuickAction } from "@/components/kit/unified-date-calendar"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { dayRange } from "@/lib/format"
import {
  TOUCH_CLEAR,
  TOUCH_CLEAR_PADDING,
  TOUCH_FIELD,
} from "@/lib/touch-field"
import { cn } from "@/lib/utils"

export type { DateDirection, DateRangePreset }

export type DateRangeValue = {
  /** Start day (`"YYYY-MM-DD"`), or `""` when unset. */
  from: string
  /** End day (`"YYYY-MM-DD"`), or `""` when unset. */
  to: string
}

const EMPTY_RANGE: DateRangeValue = { from: "", to: "" }

export const DEFAULT_RANGE_PRESETS: readonly DateRangePreset[] =
  defaultRangePresets("any")

const noop = () => () => {}
function localTodayIso(): string {
  const now = new Date()
  return formatDay(new Date(now.getFullYear(), now.getMonth(), now.getDate()))
}

/**
 * Date-range picker sharing the single-month `UnifiedDateCalendar` widget:
 * - Single month grid (`solid-muted` range tiles + live hover preview)
 * - Left `136px` sidemenu rail: ready-made ranges pinned top, each applied and
 * closed in one click; `Apply` pinned bottom, for days picked by hand
 * (a draft until `Apply`, discarded on `Esc` / outside click)
 * - Supports `direction` (`"past"` / `"future"` / `"any"`), `min` / `max`,
 * and `minDays` / `maxDays` range length limits
 * - Content-sized trigger (`w-auto`), icon then text, at most as wide as its
 * longest range in a form `Field` (`DATE_FIELD_CAP`); standalone
 * pickers default to `clearable = true` (pass `clearable={false}` for
 * required fields).
 */
export function DateRangeField({
  id,
  value,
  defaultValue,
  onChange,
  placeholder = "Pick date range",
  clearable = true,
  disabled: isDisabled = false,
  direction = "any",
  presets,
  min,
  max,
  minDays,
  maxDays,
  today,
  size = "default",
  align = "start",
  open: openProp,
  onOpenChange,
  "aria-label": ariaLabel,
  labelledBy,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  className,
}: {
  id?: string
  value?: DateRangeValue
  defaultValue?: DateRangeValue
  onChange?: (value: DateRangeValue) => void
  placeholder?: string
  /** Inline clear (`×`) on the standalone trigger (default `true`; pass `false` for required fields). */
  clearable?: boolean
  disabled?: boolean
  /** Restrict selectable days to past (`<= today`), future (`>= today`), or any. */
  direction?: DateDirection
  /** Override the left-rail quick actions. */
  presets?: readonly DateRangePreset[]
  /** Earliest pickable day (`"YYYY-MM-DD"`). */
  min?: string
  /** Latest pickable day (`"YYYY-MM-DD"`). */
  max?: string
  /** Minimum inclusive days in a valid range (e.g. `minDays={3}`). */
  minDays?: number
  /** Maximum inclusive days in a valid range (e.g. `maxDays={30}`). */
  maxDays?: number
  /** Server-supplied today (`"YYYY-MM-DD"`). */
  today?: string
  size?: "default" | "sm"
  /** Horizontal alignment of the calendar popover against its trigger. */
  align?: "start" | "center" | "end"
  /** Controlled open state of the calendar popover. */
  open?: boolean
  /** Called when the calendar popover opens or closes. */
  onOpenChange?: (open: boolean) => void
  "aria-label"?: string
  labelledBy?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
  className?: string
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpenControlled = openProp !== undefined
  const open = isDisabled ? false : isOpenControlled ? openProp : uncontrolledOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isOpenControlled) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [isOpenControlled, onOpenChange]
  )
  const [openSeq, setOpenSeq] = useState(0)
  const [draft, setDraft] = useState<DateRange | undefined>(undefined)
  const [pickingEnd, setPickingEnd] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelNow = useNow()
  const clientToday = useSyncExternalStore(noop, localTodayIso, () => "")

  useEffect(() => {
    if (open) void loadUnifiedCalendar()
  }, [open])

  useEffect(() => {
    const idle =
      window.requestIdleCallback ??
      ((run: () => void) => window.setTimeout(run, 1500))
    const handle = idle(() => void loadUnifiedCalendar())
    return () => (window.cancelIdleCallback ?? window.clearTimeout)(handle)
  }, [])

  const isControlled = value !== undefined
  const [uncontrolled, setUncontrolled] = useState<DateRangeValue>(
    defaultValue ?? EMPTY_RANGE
  )
  const activeValue = isControlled ? value : uncontrolled

  const todayIso = today ?? (panelNow ? panelNow.slice(0, 10) : clientToday)
  const todayDate = useMemo(() => {
    const parsed = parseDay(todayIso)
    if (parsed) return parsed
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  }, [todayIso])

  const { minDate, maxDate } = useMemo(
    () => resolveDateBounds({ min, max, direction, todayDate }),
    [min, max, direction, todayDate]
  )

  const parsedFrom = useMemo(
    () => parseDay(activeValue.from),
    [activeValue.from]
  )
  const parsedTo = useMemo(() => parseDay(activeValue.to), [activeValue.to])
  const committedRange = useMemo<DateRange | undefined>(() => {
    if (parsedFrom && parsedTo) {
      return parsedFrom <= parsedTo
        ? { from: parsedFrom, to: parsedTo }
        : { from: parsedTo, to: parsedFrom }
    }
    if (parsedFrom) return { from: parsedFrom, to: undefined }
    if (parsedTo) return { from: parsedTo, to: undefined }
    return undefined
  }, [parsedFrom, parsedTo])

  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setOpenSeq((seq) => seq + 1)
      setDraft(committedRange)
      setPickingEnd(
        Boolean(
          committedRange?.from &&
            !committedRange?.to &&
            !isDateOutOfBounds(committedRange.from, minDate, maxDate)
        )
      )
    }
  }

  const disabled = useMemo(
    () => [
      ...(minDate ? [{ before: minDate }] : []),
      ...(maxDate ? [{ after: maxDate }] : []),
    ],
    [minDate, maxDate]
  )

  const commit = (next: DateRangeValue) => {
    if (!isControlled) setUncontrolled(next)
    onChange?.(next)
  }

  const isValidSpan = (from: Date, to: Date) => {
    const span = diffDaysInclusive(from, to)
    if (minDays !== undefined && span < minDays) return false
    if (maxDays !== undefined && span > maxDays) return false
    return true
  }

  const resolvedPresets = useMemo<CalendarQuickAction[]>(() => {
    const source = presets ?? defaultRangePresets(direction)
    const draftFromIso = draft?.from ? formatDay(draft.from) : ""
    const draftToIso = draft?.to ? formatDay(draft.to) : ""
    return source.map((preset) => {
      const [rawFrom, rawTo] = preset.range(todayDate)
      const [normFrom, normTo] =
        rawFrom <= rawTo ? [rawFrom, rawTo] : [rawTo, rawFrom]
      const fullyOutside = Boolean(
        (minDate && normTo < minDate) || (maxDate && normFrom > maxDate)
      )
      const clampedFrom = clampDate(normFrom, minDate, maxDate)
      const clampedTo = clampDate(normTo, minDate, maxDate)
      const safeTo = clampedTo < clampedFrom ? clampedFrom : clampedTo
      const valid = !fullyOutside && isValidSpan(clampedFrom, safeTo)
      return {
        label: preset.label,
        active:
          valid &&
          !pickingEnd &&
          draftFromIso === formatDay(clampedFrom) &&
          draftToIso === formatDay(safeTo),
        disabled: !valid,
        // Ready-made, so there is nothing to confirm: applied, and closed.
        onSelect: () => {
          setDraft({ from: clampedFrom, to: safeTo })
          commit({ from: formatDay(clampedFrom), to: formatDay(safeTo) })
          setPickingEnd(false)
          setOpen(false)
        },
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isValidSpan closes over minDays/maxDays listed below; commit only over onChange, isControlled
  }, [
    presets,
    direction,
    todayDate,
    minDate,
    maxDate,
    minDays,
    maxDays,
    draft,
    pickingEnd,
    onChange,
    isControlled,
    setOpen,
  ])

  const canApply = (() => {
    if (pickingEnd) return false
    if (!draft?.from) return false
    const end = draft.to ?? draft.from
    if (
      isDateOutOfBounds(draft.from, minDate, maxDate) ||
      isDateOutOfBounds(end, minDate, maxDate)
    ) {
      return false
    }
    return isValidSpan(draft.from, end)
  })()

  const incomplete = Boolean(
    (parsedFrom && !parsedTo) || (!parsedFrom && parsedTo)
  )
  const display = parsedFrom
    ? parsedTo
      ? dayRange(activeValue.from, activeValue.to)
      : `${dayRange(activeValue.from, activeValue.from)} – ...`
    : parsedTo
      ? `... – ${dayRange(activeValue.to, activeValue.to)}`
      : ""
  const hasValue = Boolean(parsedFrom && parsedTo)
  const cap = dateFieldCap(
    Math.max(2 * longestDayLength() + " – ".length, placeholder.length)
  )
  const defaultMonth =
    committedRange?.from ?? clampDate(todayDate, minDate, maxDate)

  // Inside a FilterField: the field's pill, named by the field while unset.
  const field = useFilterField()
  const { collisionPadding, syncOnOpen, finalFocus } = useDatePopoverLayout({
    open,
    setOpen,
    triggerRef,
    anchorRef: field?.anchorRef,
  })
  const effectiveClearable = clearable && !field
  const showTriggerClear = effectiveClearable && hasValue && !isDisabled
  const triggerAriaLabel = ariaLabel
    ? `${ariaLabel}: ${display || field?.label || placeholder}`
    : field && field.active && display
      ? `${field.label}: ${display}`
      : undefined
  const triggerLabelledBy = triggerAriaLabel ? undefined : labelledBy
  const valueId = useId()
  const exposeValueInDesc = Boolean(!field && triggerLabelledBy && display)
  const triggerDescribedBy =
    [exposeValueInDesc ? valueId : null, describedBy]
      .filter(Boolean)
      .join(" ") || undefined

  const handleOpenChange = (next: boolean) => {
    if (next && isDisabled) return
    if (next) {
      void loadUnifiedCalendar()
      syncOnOpen()
    }
    setOpen(next)
  }

  const triggerEl = (
    <PopoverTrigger
      render={
        <Button
          ref={triggerRef}
          id={id}
          variant="outline"
          size={size}
          disabled={isDisabled}
          {...(!effectiveClearable && !field
            ? { "data-slot": "date-range-field" }
            : undefined)}
          style={effectiveClearable || field ? undefined : cap}
          data-active={hasValue ? "true" : undefined}
          aria-label={triggerAriaLabel}
          aria-labelledby={triggerLabelledBy}
          aria-describedby={triggerDescribedBy}
          aria-invalid={invalid || undefined}
          onPointerEnter={() => void loadUnifiedCalendar()}
          onFocus={() => void loadUnifiedCalendar()}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && !open && !isDisabled) {
              event.preventDefault()
              void loadUnifiedCalendar()
              handleOpenChange(true)
            }
          }}
          className={cn(
            "justify-start gap-1.5 border-input text-sm font-normal tabular-nums disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity)",
            !field && "text-foreground",
            !field && size === "default" && TOUCH_FIELD,
            effectiveClearable ? "w-full min-w-0" : "w-auto min-w-0",
            // Over its ×, the field stays lit and the × takes one step more.
            effectiveClearable &&
              // eslint-disable-next-line no-restricted-syntax -- split-field parent group-hover keeps field lit over sibling clear button
              "not-disabled:not-aria-disabled:group-hover/date-range-field:bg-control-hover",
            !field && "pl-2.5",
            "has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2",
            showTriggerClear
              ? cn("pr-8", size === "default" && TOUCH_CLEAR_PADDING)
              : !field && "pr-2",
            !effectiveClearable && !field && DATE_FIELD_CAP,
            !effectiveClearable && className,
            filterTriggerClass(field),
            field?.active && "font-medium"
          )}
        />
      }
    >
      {!field?.valueOnly ? (
        <CalendarIcon
          className={cn(
            "size-3.5 shrink-0 transition-colors duration-150",
            field
              ? "text-current"
              : cn(
                  "text-muted-foreground",
                  !isDisabled &&
                    (effectiveClearable
                      ? "group-hover/date-range-field:text-foreground"
                      : "group-hover/button:text-foreground"),
                  (hasValue || open) && "text-foreground"
                )
          )}
          aria-hidden="true"
        />
      ) : null}
      {field ? (
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-left",
            incomplete && "text-muted-foreground",
            !display &&
              (field.valueOnly
                ? cn(
                    "text-muted-foreground transition-colors duration-150",
                    !isDisabled &&
                      "group-hover/button:text-foreground group-aria-expanded/button:text-foreground"
                  )
                : cn(
                    "in-data-[slot=filter-value]:text-muted-foreground in-data-[slot=filter-value]:transition-colors in-data-[slot=filter-value]:duration-150",
                    !isDisabled &&
                      "in-data-[slot=filter-value]:group-hover/button:text-foreground in-data-[slot=filter-value]:group-aria-expanded/button:text-foreground"
                  ))
          )}
        >
          {display || field.label}
        </span>
      ) : (
        <span
          id={exposeValueInDesc ? valueId : undefined}
          className={cn(
            "min-w-0 truncate text-left",
            (!display || incomplete) &&
              cn(
                "text-muted-foreground transition-colors duration-150",
                !isDisabled &&
                  (effectiveClearable
                    ? "group-hover/date-range-field:text-foreground"
                    : "group-hover/button:text-foreground"),
                open && "text-foreground"
              )
          )}
        >
          {display || placeholder}
        </span>
      )}
      {/* Trailing chevron matches SelectField/MultiSelect; omitted when the inline ×
          or FilterField's × shows so Button's `:has(>svg:last-child)` never triggers. */}
      {!showTriggerClear &&
      !field?.valueOnly &&
      !(field?.active && field.clearable) ? (
        <ChevronDownIcon
          className={cn(
            "ml-auto size-4 shrink-0 transition-[color,rotate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            field
              ? "text-current"
              : cn(
                  "text-muted-foreground",
                  !isDisabled &&
                    (effectiveClearable
                      ? "group-hover/date-range-field:text-foreground"
                      : "group-hover/button:text-foreground"),
                  (hasValue || open) && "text-foreground"
                ),
            open && "rotate-180"
          )}
          aria-hidden="true"
        />
      ) : null}
    </PopoverTrigger>
  )

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setDraft(committedRange)
          setPickingEnd(false)
        }
      }}
    >
      {effectiveClearable ? (
        <div
          data-slot="date-range-field"
          style={cap}
          className={cn(
            "group/date-range-field relative inline-flex w-auto min-w-0 items-center text-sm",
            // Its cap is in characters of the text it holds.
            size === "default" &&
              "in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base",
            DATE_FIELD_CAP,
            className
          )}
        >
          {triggerEl}
          {showTriggerClear ? (
            <ClearButton
              surface="pill"
              aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear date range"}
              onClick={() => {
                setDraft(undefined)
                setPickingEnd(false)
                commit(EMPTY_RANGE)
                triggerRef.current?.focus()
              }}
              className={cn(
                "absolute right-[3px]",
                size === "default" && TOUCH_CLEAR
              )}
            />
          ) : null}
        </div>
      ) : (
        triggerEl
      )}
      <PopoverContent
        align={align}
        anchor={field?.anchorRef}
        sideOffset={6}
        collisionPadding={collisionPadding}
        className="max-h-(--available-height) w-auto max-w-[min(calc(100vw-1rem),var(--available-width))] overflow-y-auto p-0"
        ref={popup}
        initialFocus={() => dayToFocus(popup.current)}
        finalFocus={finalFocus}
      >
        <LazyUnifiedCalendar
          mode="range"
          open={open}
          openSeq={openSeq}
          popup={popup}
          selected={draft}
          pickingEnd={pickingEnd}
          minDays={minDays}
          maxDays={maxDays}
          defaultMonth={defaultMonth}
          startMonth={minDate}
          endMonth={maxDate}
          disabled={disabled}
          today={todayDate}
          presets={resolvedPresets}
          canApply={canApply}
          onSelectRange={(range, triggerDate) => {
            // First click (starting a fresh range): stage `from` and enter pickingEnd.
            if (!pickingEnd) {
              const clicked =
                triggerDate ??
                (range?.from &&
                draft?.from &&
                formatDay(range.from) === formatDay(draft.from) &&
                range.to
                  ? range.to
                  : range?.from)
              if (clicked) {
                setDraft({ from: clicked, to: undefined })
                setPickingEnd(true)
              }
              return
            }
            // Second click (completing range): normalize [start, end] and stage draft for Apply.
            // Re-clicking the start day when minDays >= 2 fails isValidSpan and keeps
            // `draft = { from: anchor, to: undefined }` while staying in pickingEnd mode.
            const anchor = draft?.from
            const end = triggerDate ?? range?.to ?? range?.from
            if (!anchor || !end) return
            const [start, finish] =
              anchor <= end ? [anchor, end] : [end, anchor]
            if (!isValidSpan(start, finish)) return
            setDraft({ from: start, to: finish })
            setPickingEnd(false)
          }}
          onApply={() => {
            if (!canApply || !draft?.from) return
            const end = draft.to ?? draft.from
            const [start, finish] =
              draft.from <= end ? [draft.from, end] : [end, draft.from]
            commit({ from: formatDay(start), to: formatDay(finish) })
            setPickingEnd(false)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Unified single-component entry point for both `"single"` and `"range"` modes
 * backed by the exact same single-month `UnifiedDateCalendar` widget.
 */
export function DatePicker(
  props:
    | ({ mode?: "single" } & React.ComponentProps<typeof DateField>)
    | ({ mode: "range" } & React.ComponentProps<typeof DateRangeField>)
) {
  if (props.mode === "range") {
    const { mode: _mode, ...rest } = props
    void _mode
    return <DateRangeField {...rest} />
  }
  const { mode: _mode, ...rest } = props
  void _mode
  return <DateField {...rest} />
}
