"use client"

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react"
import dynamic from "next/dynamic"
import { CalendarIcon, ChevronDownIcon } from "lucide-react"

import {
  clampDate,
  dayToFocus,
  defaultSinglePresets,
  formatDay,
  isDateOutOfBounds,
  parseDay,
  resolveDateBounds,
  type DateDirection,
  type SingleDatePreset,
} from "@/components/kit/date-field-days"
import {
  filterTriggerClass,
  useFilterField,
} from "@/components/kit/filter-context"
import { isSaveChord, useFormPopoverLayout } from "@/components/kit/form-bar"
import {
  useFormFieldCheck,
  useFormFieldDirty,
  useFormFieldReset,
} from "@/components/kit/form-state"
import { LoadingGate } from "@/components/kit/loading-gate"
import { ClearButton } from "@/components/kit/search-input"
import { useNow } from "@/components/kit/ashy-context"
import type UnifiedDateCalendarType from "@/components/kit/unified-date-calendar"
import type { CalendarQuickAction } from "@/components/kit/unified-date-calendar"
import { Button } from "@/components/ui/button"
import { FieldError } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { day as formatDayLabel } from "@/lib/format"
import {
  TOUCH_CLEAR,
  TOUCH_CLEAR_PADDING,
  TOUCH_FIELD,
} from "@/lib/touch-field"
import { cn } from "@/lib/utils"

export type { DateDirection, SingleDatePreset }

export function UnifiedCalendarSkeleton({
  delayed = true,
}: {
  /** Apply CSS 150ms reveal delay when rendered standalone outside LoadingGate. */
  delayed?: boolean
} = {}) {
  return (
    <div
      aria-busy="true"
      className={cn(
        "flex w-[294px] flex-col overflow-clip rounded-[inherit] sm:h-[min(337px,var(--available-height,337px))] sm:w-[430px] sm:flex-row pointer-coarse:w-[322px] sm:pointer-coarse:h-auto sm:pointer-coarse:w-[458px]",
        delayed && "animate-skeleton-in"
      )}
    >
      {/* The rail of presets with its button, as high as the calendar's own. */}
      <div className="order-2 flex w-[294px] shrink-0 flex-col gap-1.5 border-t border-border bg-overlay-band p-2 sm:order-1 sm:w-[136px] sm:border-t-0 sm:border-r max-sm:pointer-coarse:w-[322px]">
        <div className="grid grid-cols-3 gap-1 sm:grid-cols-1 sm:gap-0.5 sm:pointer-coarse:gap-1">
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className="flex h-8 items-center px-2 pointer-coarse:h-10"
            >
              <Skeleton className="h-3.5 w-full" />
            </div>
          ))}
        </div>
        <div className="border-t border-border pt-1.5 sm:mt-auto sm:pt-2">
          <Skeleton className="h-8 w-full rounded-lg pointer-coarse:h-10" />
        </div>
      </div>
      <div className="order-1 flex w-[294px] flex-1 flex-col gap-3 p-3 sm:order-2 pointer-coarse:w-[322px]">
        <Skeleton className="h-7 w-32 shrink-0 rounded-md" />
        <Skeleton className="min-h-68.25 w-full flex-1 rounded-lg sm:not-pointer-coarse:min-h-0 pointer-coarse:min-h-76.25" />
      </div>
    </div>
  )
}

let loadedCalendar: ComponentType<
  React.ComponentProps<typeof UnifiedDateCalendarType>
> | null = null

export const loadUnifiedCalendar = () =>
  import("./unified-date-calendar").then((mod) => {
    loadedCalendar = mod.default
    return mod
  })

export function getLoadedUnifiedCalendar() {
  return loadedCalendar
}

/**
 * react-day-picker (~30 kB gzipped) loads on demand: when the browser is
 * idle after a DateField mounts, or on hover / focus of its trigger.
 */
export const DynamicUnifiedCalendar = dynamic(loadUnifiedCalendar, {
  ssr: false,
  loading: () => <UnifiedCalendarSkeleton />,
})

/**
 * Renders the preloaded calendar synchronously when already cached, or loads it
 * through `LoadingGate` under one stable component identity so the popover's
 * focused node never unmounts mid-open when the module finishes loading.
 */
export function LazyUnifiedCalendar(
  props: React.ComponentProps<typeof UnifiedDateCalendarType>
) {
  const [Panel, setPanel] = useState<ComponentType<
    React.ComponentProps<typeof UnifiedDateCalendarType>
  > | null>(() => loadedCalendar)

  useEffect(() => {
    if (Panel) return
    let active = true
    void loadUnifiedCalendar().then((mod) => {
      if (active) setPanel(() => mod.default)
    })
    return () => {
      active = false
    }
  }, [Panel])

  return (
    <LoadingGate
      loading={!Panel}
      fallback={<UnifiedCalendarSkeleton delayed={false} />}
      delayMs={150}
      minVisibleMs={450}
      fadeOutMs={200}
      className="min-h-[min(337px,var(--available-height,337px))] w-[294px] sm:w-[430px] pointer-coarse:w-[322px] sm:pointer-coarse:w-[458px]"
    >
      {Panel ? <Panel {...props} /> : null}
    </LoadingGate>
  )
}

const noop = () => () => {}
function localTodayIso(): string {
  const now = new Date()
  return formatDay(new Date(now.getFullYear(), now.getMonth(), now.getDate()))
}

/** "05 Dec 2026" (day-first, always 2-digit day, never ambiguous 05/12). */
function longDay(value: string): string {
  if (!parseDay(value)) return ""
  return formatDayLabel(value)
}

/** Characters in the longest day the panel's locale writes. */
let longestDay = 0
export function longestDayLength() {
  if (!longestDay)
    for (let month = 0; month < 12; month++)
      longestDay = Math.max(
        longestDay,
        longDay(formatDay(new Date(2028, month, 28))).length
      )
  return longestDay
}

/**
 * How wide a date field grows: its longest text, the icon and the ×. A form
 * (`FieldRow`, `FieldGroup`) sets its width instead (`--field-w`), so it ends
 * where its neighbours do; a phone gives it the full width.
 */
export const DATE_FIELD_CAP =
  "max-w-[min(100%,var(--field-w,var(--date-field-w)))] max-sm:max-w-full"
export function dateFieldCap(chars: number) {
  return {
    "--date-field-w": `calc(${chars}ch + 4.5rem)`,
  } as React.CSSProperties
}

/**
 * Keeps calendar popover `collisionPadding` in step with FormBar height changes
 * (e.g. mobile wrap) and closes the popover cleanly when a resize or sidebar
 * reflow pushes its trigger outside the visible scroll viewport instead of
 * leaving an orphaned popup floating over unrelated content.
 */
export function useDatePopoverLayout({
  open,
  setOpen,
  triggerRef,
  anchorRef,
}: {
  open: boolean
  setOpen: (next: boolean) => void
  triggerRef: React.RefObject<HTMLButtonElement | null>
  anchorRef?: React.RefObject<HTMLElement | null>
}) {
  return useFormPopoverLayout({
    open,
    onAutoClose: () => setOpen(false),
    triggerRef,
    anchorRef,
  })
}

/**
 * THE single-date picker (docs/DESIGN_GUIDELINES.md §5): an `h-8` outline
 * trigger, the calendar icon then the date ("18 Nov 2026"), that opens the
 * shared single-month `UnifiedDateCalendar` with a left quick-action +
 * `Apply` sidemenu. Content-sized; in a form `Field` as wide as its longest
 * date (`DATE_FIELD_CAP`).
 *
 * Clicking a day stages a draft inside the popover until `Apply`; quick
 * actions commit and close in one click, and `Esc` / outside click discards
 * any uncommitted changes. Standalone pickers default to `clearable = true`
 * (pass `clearable={false}` for required fields).
 */
export function DateField({
  id,
  value,
  defaultValue,
  onChange,
  placeholder = "Pick a date",
  clearable = true,
  disabled: isDisabled = false,
  direction = "any",
  presets,
  min,
  max,
  today,
  size = "default",
  align = "start",
  open: openProp,
  onOpenChange,
  "aria-label": ariaLabel,
  labelledBy,
  "aria-describedby": describedBy,
  invalid: invalidProp,
  "aria-invalid": ariaInvalid,
  className,
}: {
  id?: string
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  placeholder?: string
  /** Inline clear (`×`) on the standalone trigger (default `true`; pass `false` for required fields). */
  clearable?: boolean
  disabled?: boolean
  /** Restrict selectable days to past (`<= today`), future (`>= today`), or any. */
  direction?: DateDirection
  /** Override the left-rail quick actions. */
  presets?: readonly SingleDatePreset[]
  /** Earliest pickable day, `"YYYY-MM-DD"`. */
  min?: string
  /** Latest pickable day, `"YYYY-MM-DD"`. */
  max?: string
  /** The day marked as today (and default when uncontrolled), `"YYYY-MM-DD"`. */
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
  invalid?: boolean
  "aria-invalid"?: boolean
  className?: string
}) {
  const invalid = invalidProp ?? ariaInvalid
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpenControlled = openProp !== undefined
  const open = isDisabled
    ? false
    : isOpenControlled
      ? openProp
      : uncontrolledOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isOpenControlled) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [isOpenControlled, onOpenChange]
  )
  const [openSeq, setOpenSeq] = useState(0)
  const [draft, setDraft] = useState<Date | undefined>(undefined)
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
  const clampedTodayDate = useMemo(
    () => clampDate(todayDate, minDate, maxDate),
    [todayDate, minDate, maxDate]
  )
  const clampedTodayIso = formatDay(clampedTodayDate)

  const [uncontrolledValue, setUncontrolledValue] = useState<
    string | undefined
  >(defaultValue)
  const isControlled = value !== undefined
  const activeValue = isControlled
    ? value
    : (uncontrolledValue ?? clampedTodayIso)

  const committedDate = useMemo(() => parseDay(activeValue), [activeValue])

  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setOpenSeq((seq) => seq + 1)
      setDraft(committedDate)
    }
  }

  const disabled = useMemo(
    () => [
      ...(minDate ? [{ before: minDate }] : []),
      ...(maxDate ? [{ after: maxDate }] : []),
    ],
    [minDate, maxDate]
  )

  const commit = (nextIso: string) => {
    if (!isControlled) setUncontrolledValue(nextIso)
    onChange?.(nextIso)
  }

  const resolvedPresets = useMemo<CalendarQuickAction[]>(() => {
    const source = presets ?? defaultSinglePresets(direction)
    const draftIso = draft ? formatDay(draft) : ""
    return source.map((preset) => {
      const target = preset.date(todayDate)
      const outOfBounds = isDateOutOfBounds(target, minDate, maxDate)
      return {
        label: preset.label,
        active: !outOfBounds && draftIso === formatDay(target),
        disabled: outOfBounds,
        onSelect: () => {
          setDraft(target)
          commit(formatDay(target))
          setOpen(false)
        },
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commit closes over onChange, isControlled
  }, [
    presets,
    direction,
    todayDate,
    minDate,
    maxDate,
    draft,
    onChange,
    isControlled,
    setOpen,
  ])

  const display = activeValue ? longDay(activeValue) : ""
  const cap = dateFieldCap(Math.max(longestDayLength(), placeholder.length))
  // Inside a FilterField: the field's pill, named by the field while unset.
  const field = useFilterField()
  const effectiveClearable = clearable && !field
  const showTriggerClear =
    effectiveClearable && Boolean(committedDate) && !isDisabled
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

  const { collisionPadding, syncOnOpen, finalFocus } = useDatePopoverLayout({
    open,
    setOpen,
    triggerRef,
    anchorRef: field?.anchorRef,
  })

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
            ? { "data-slot": "date-field" }
            : undefined)}
          style={effectiveClearable || field ? undefined : cap}
          data-active={display ? "true" : undefined}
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
            effectiveClearable ? "w-full min-w-0" : "w-auto min-w-0",
            // Over its ×, the field stays lit and the × takes one step more.
            effectiveClearable &&
              // eslint-disable-next-line no-restricted-syntax -- split-field parent group-hover keeps field lit over sibling clear button
              "not-disabled:not-aria-disabled:group-hover/date-field:bg-control-hover",
            !field && "pl-2.5",
            "has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2",
            showTriggerClear
              ? cn(
                  "pr-8 in-data-[slot=date-time-field]:sm:pointer-fine:pr-[27px]",
                  size === "default" && TOUCH_CLEAR_PADDING,
                  // Beside a time the date ends where the × begins.
                  "in-data-[slot=date-time-field]:sm:pointer-coarse:pr-8"
                )
              : !field && "pr-2",
            "justify-start gap-1.5 border-input text-sm font-normal tabular-nums disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity)",
            !field && "text-foreground",
            !field && size === "default" && TOUCH_FIELD,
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
            "size-3.5 shrink-0",
            // On touch, a date and time too narrow for both keep the date whole.
            "sm:pointer-coarse:@max-[231px]/date-time:hidden",
            !field &&
              cn(
                "text-muted-foreground transition-colors duration-150",
                !isDisabled &&
                  (effectiveClearable
                    ? "group-hover/date-field:text-foreground"
                    : "group-hover/button:text-foreground"),
                (Boolean(display) || open) && "text-foreground"
              )
          )}
          aria-hidden="true"
        />
      ) : null}
      {field ? (
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-left",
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
            !display &&
              cn(
                "text-muted-foreground transition-colors duration-150",
                !isDisabled &&
                  (effectiveClearable
                    ? "group-hover/date-field:text-foreground"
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
            "ml-auto size-4 shrink-0 duration-150 ease-out",
            field
              ? "transition-[rotate]"
              : cn(
                  "text-muted-foreground transition-[color,rotate]",
                  !isDisabled &&
                    (effectiveClearable
                      ? "group-hover/date-field:text-foreground"
                      : "group-hover/button:text-foreground"),
                  (Boolean(display) || open) && "text-foreground"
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
        if (!next) setDraft(committedDate)
      }}
    >
      {effectiveClearable ? (
        <div
          data-slot="date-field"
          style={cap}
          className={cn(
            "group/date-field relative inline-flex w-auto min-w-0 items-center text-sm",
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
              aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear date"}
              onClick={() => {
                setDraft(undefined)
                commit("")
                triggerRef.current?.focus()
              }}
              className={cn(
                "absolute right-1",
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
          mode="single"
          open={open}
          openSeq={openSeq}
          popup={popup}
          selected={draft}
          defaultMonth={committedDate ?? clampedTodayDate}
          startMonth={minDate}
          endMonth={maxDate}
          disabled={disabled}
          today={todayDate}
          presets={resolvedPresets}
          canApply={Boolean(draft)}
          onSelectDay={(date) => {
            if (date) setDraft(date)
          }}
          onApply={() => {
            if (!draft) return
            commit(formatDay(draft))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** 24-hour "HH:MM". */
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

/**
 * "0930", "930", "9:30" and "09.30" as "09:30", or nothing: a phone's number
 * keypad has no colon.
 */
function readTime(text: string): string | null {
  const [, hours, minutes] = /^(\d{1,2})[:.]?(\d{2})$/.exec(text) ?? []
  const time = `${hours?.padStart(2, "0")}:${minutes}`
  return TIME.test(time) ? time : null
}

function invalidTimeMessage(committedTime: string): string {
  return committedTime
    ? `A time from 00:00 to 23:59; ${committedTime} is still set`
    : "Enter a time from 00:00 to 23:59"
}

/**
 * A UTC day + time: `DateField` and a 5-character `HH:MM` text input, one
 * row, both the same height. Value `"YYYY-MM-DDTHH:MM"`, `""` = none. Digits
 * alone are enough: "930" becomes "09:30" on leaving the box, Enter or ⌘S.
 */
export function DateTimeField({
  id,
  value,
  onChange,
  label,
  placeholder,
  clearable = true,
  disabled = false,
  direction = "any",
  min,
  max,
  today,
  defaultTime = "00:00",
  size = "default",
  align,
  onTimeErrorChange,
  "aria-describedby": describedBy,
  invalid: invalidProp,
  "aria-invalid": ariaInvalid,
  title,
  className,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  /** Accessible name of the pair ("From (UTC)"). */
  label: string
  /** Trigger placeholder when empty (defaults to DateField's "Pick a date"). */
  placeholder?: string
  /** Inline clear (`×`) on the date trigger (default `true`; pass `false` for required fields). */
  clearable?: boolean
  disabled?: boolean
  direction?: DateDirection
  min?: string
  max?: string
  /** Optional today override (`"YYYY-MM-DD"`). */
  today?: string
  /** The time a freshly picked day gets. */
  defaultTime?: string
  size?: "default" | "sm"
  /** Horizontal alignment of the calendar popover against its trigger. */
  align?: "start" | "center" | "end"
  /** Called when the HH:MM input enters or leaves an invalid-time state so forms can block submit and render one FieldError. */
  onTimeErrorChange?: (error: string | null) => void
  "aria-describedby"?: string
  invalid?: boolean
  "aria-invalid"?: boolean
  title?: string
  className?: string
}) {
  const invalid = invalidProp ?? ariaInvalid
  const panelNow = useNow()
  const clientToday = useSyncExternalStore(noop, localTodayIso, () => "")
  const todayIso = today ?? (panelNow ? panelNow.slice(0, 10) : clientToday)
  const clampedTodayIso = useMemo(() => {
    const parsedToday = parseDay(todayIso)
    if (!parsedToday) return ""
    const { minDate, maxDate } = resolveDateBounds({
      min,
      max,
      direction,
      todayDate: parsedToday,
    })
    return formatDay(clampDate(parsedToday, minDate, maxDate))
  }, [todayIso, min, max, direction])
  const day = value.slice(0, 10)
  const time = value.length >= 16 ? value.slice(11, 16) : ""
  const [seenValue, setSeenValue] = useState(value)
  const [draft, setDraft] = useState<string | null>(null)
  const [timeError, setTimeError] = useState(false)

  // Incoming value changed (Undo, Discard, parent update): drop stale draft/error.
  if (seenValue !== value) {
    setSeenValue(value)
    setDraft(null)
    setTimeError(false)
  }

  const timeErrorMessage = timeError ? invalidTimeMessage(time) : null
  const draftRef = useRef<string | null>(null)
  const timeRef = useRef(time)
  /** The press under way brings the focus into the time box. */
  const entersRef = useRef(false)
  const latestOnTimeErrorChange = useRef(onTimeErrorChange)
  const lastReportedError = useRef<string | null | undefined>(undefined)

  useIsomorphicLayoutEffect(() => {
    draftRef.current = draft
    timeRef.current = time
    latestOnTimeErrorChange.current = onTimeErrorChange
  })

  const reportTimeError = useCallback((next: string | null) => {
    if (lastReportedError.current === next) return
    lastReportedError.current = next
    latestOnTimeErrorChange.current?.(next)
  }, [])

  useEffect(() => {
    reportTimeError(timeErrorMessage)
  }, [reportTimeError, timeErrorMessage])
  useEffect(
    () => () => {
      lastReportedError.current = null
      latestOnTimeErrorChange.current?.(null)
    },
    []
  )

  useFormFieldDirty(Boolean(draft) && (readTime(draft!) ?? draft) !== time)

  useFormFieldReset(() => {
    draftRef.current = null
    setDraft(null)
    setTimeError(false)
    reportTimeError(null)
  })

  useFormFieldCheck(() => {
    const currentDraft = draftRef.current
    if (currentDraft === null || currentDraft === "") {
      if (currentDraft === "") {
        draftRef.current = null
        setDraft(null)
      }
      setTimeError(false)
      reportTimeError(null)
      return null
    }
    if (!TIME.test(currentDraft)) {
      const message = invalidTimeMessage(timeRef.current)
      setTimeError(true)
      reportTimeError(message)
      return message
    }
    return null
  })

  const commitTime = (next: string) => {
    const targetDay = day || clampedTodayIso
    // Without a day to put it on, the time waits in the box.
    draftRef.current = targetDay ? null : next
    setDraft(draftRef.current)
    setTimeError(false)
    reportTimeError(null)
    if (targetDay) onChange(`${targetDay}T${next}`)
  }

  /** Typing is done: read the box, or say what is wrong with it. */
  const finishTime = () => {
    const text = draftRef.current
    const read = text && readTime(text)
    if (read) {
      commitTime(read)
    } else if (text) {
      setTimeError(true)
      reportTimeError(invalidTimeMessage(timeRef.current))
    } else {
      draftRef.current = null
      setDraft(null)
      setTimeError(false)
      reportTimeError(null)
    }
  }

  const errorId = useId()
  const timeDescribedBy =
    [describedBy, timeError && !onTimeErrorChange ? errorId : null]
      .filter(Boolean)
      .join(" ") || undefined
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <div
        data-slot="date-time-field"
        role="group"
        aria-label={label}
        title={title}
        className={cn(
          "flex min-w-0 items-center gap-1",
          // In a form the pair takes the width, and the date what the time leaves.
          "in-data-[slot=field-group]:*:[--field-w:100%] in-data-[slot=field-row]:*:[--field-w:100%] sm:max-w-(--field-w)",
          // A container has no width of its own: the second class gives it one
          // where the field is as wide as its content.
          "in-data-[slot=field]:sm:pointer-coarse:@container/date-time in-data-[slot=field]:sm:pointer-coarse:[contain-intrinsic-inline-size:14.5rem]"
        )}
      >
        <DateField
          id={id}
          value={day}
          placeholder={placeholder}
          clearable={clearable}
          disabled={disabled}
          direction={direction}
          min={min}
          max={max}
          today={today}
          size={size}
          align={align}
          aria-label={`${label} day`}
          aria-describedby={describedBy}
          aria-invalid={invalid && !timeError ? true : undefined}
          // Up to its cap, so the time stays put as the date is set.
          className="w-full"
          onChange={(next) => {
            if (!next) {
              draftRef.current = null
              setDraft(null)
              setTimeError(false)
              reportTimeError(null)
              onChange("")
              return
            }
            const pickedTime = (draft && readTime(draft)) || time || defaultTime
            draftRef.current = null
            setDraft(null)
            setTimeError(false)
            reportTimeError(null)
            onChange(`${next}T${pickedTime}`)
          }}
        />
        <Input
          data-field-control=""
          aria-label={`${label} time, HH:MM`}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          // The press that enters the box takes the whole time, as Tab does: it is
          // full, and a cursor in it would let nothing in. The next one sets it.
          onPointerDown={(event) => {
            entersRef.current = document.activeElement !== event.currentTarget
          }}
          onClick={(event) => {
            if (entersRef.current) event.currentTarget.select()
            entersRef.current = false
          }}
          onDoubleClick={(event) => event.currentTarget.select()}
          maxLength={5}
          placeholder="HH:MM"
          disabled={disabled}
          value={draft ?? time}
          aria-describedby={timeDescribedBy}
          aria-invalid={invalid || timeError || undefined}
          onChange={(event) => {
            const text = event.target.value
            draftRef.current = text
            setDraft(text)
            const read = readTime(text)
            // Rewritten only once whole or out of focus (typed before the
            // page had loaded): "123" may become "1230".
            if (
              read &&
              (read === text || event.target !== document.activeElement)
            ) {
              commitTime(read)
            } else if (timeError && (text === "" || read)) {
              setTimeError(false)
              reportTimeError(null)
            }
          }}
          onKeyDown={(event) => {
            // Before the form is sent: it sends what is committed.
            if (event.key === "Enter" || isSaveChord(event.nativeEvent))
              finishTime()
          }}
          onBlur={finishTime}
          className={cn(
            // No side padding: all of "HH:MM" fits, at 16px too.
            "w-15 shrink-0 px-0 text-center tabular-nums max-sm:w-20",
            size === "sm"
              ? "h-7 text-sm max-sm:text-sm in-data-[slot=field]:max-sm:h-7 in-data-[slot=field]:max-sm:text-sm pointer-coarse:text-sm in-data-[slot=field]:pointer-coarse:h-7 in-data-[slot=field]:pointer-coarse:text-sm"
              : "h-8"
          )}
        />
      </div>
      {timeErrorMessage && !onTimeErrorChange ? (
        <FieldError id={errorId}>{timeErrorMessage}</FieldError>
      ) : null}
    </div>
  )
}
