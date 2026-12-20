"use client"

import * as React from "react"
import { cn } from "cn"
import {
  DayPicker,
  getDefaultClassNames,
  useDayPicker,
  type CaptionLabelProps,
  type ChevronProps,
  type DayButton,
  type DropdownProps,
  type MonthCaptionProps,
  type RootProps,
  type WeekNumberProps,
  type WeeksProps,
} from "react-day-picker"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const DEFAULT_START_MONTH = new Date(1970, 0, 1)
const DEFAULT_END_MONTH = new Date(2050, 11, 31)

type CalendarMonthTransition = {
  seq: number
  dir: -1 | 0 | 1
}

const DEFAULT_MONTH_TRANSITION: CalendarMonthTransition = { seq: 0, dir: 0 }

const CalendarNavContext = React.createContext<CalendarMonthTransition>(
  DEFAULT_MONTH_TRANSITION
)

function formatLocalDay(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0")
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function selectedAnchorDate(selected: unknown): Date | undefined {
  if (selected instanceof Date) return selected
  if (Array.isArray(selected) && selected[0] instanceof Date) return selected[0]
  if (
    selected &&
    typeof selected === "object" &&
    "from" in selected &&
    (selected as { from?: unknown }).from instanceof Date
  ) {
    return (selected as { from: Date }).from
  }
  return undefined
}

function monthIndex(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth()
}

// Hoisted to module scope so DayPicker keeps stable component identities across
// renders and never remounts the calendar subtree mid-transition.
function CalendarRoot({ className, rootRef, ...props }: RootProps) {
  return (
    <div
      data-slot="calendar"
      ref={rootRef}
      className={cn(className)}
      {...props}
    />
  )
}

function CalendarChevron({ className, orientation, ...props }: ChevronProps) {
  if (orientation === "left") {
    return <ChevronLeftIcon className={cn("size-4", className)} {...props} />
  }
  if (orientation === "right") {
    return <ChevronRightIcon className={cn("size-4", className)} {...props} />
  }
  return <ChevronDownIcon className={cn("size-4", className)} {...props} />
}

function CalendarWeekNumber({ children, ...props }: WeekNumberProps) {
  return (
    <td {...props}>
      <div className="flex size-(--cell-size) items-center justify-center text-center tabular-nums">
        {children}
      </div>
    </td>
  )
}

function CalendarWeeks({ className, ...props }: WeeksProps) {
  const { seq, dir } = React.useContext(CalendarNavContext)
  return (
    <tbody
      key={seq}
      className={cn(
        "block",
        dir !== 0 &&
          "animate-in duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 motion-reduce:animate-none",
        dir === 1 && "slide-in-from-right-2",
        dir === -1 && "slide-in-from-left-2",
        className
      )}
      {...props}
    />
  )
}

function EmptyNav() {
  return null
}

/**
 * Keeps the `role="status"` / `aria-live="polite"` node mounted across month
 * transitions while sliding only its inner text span on `seq` changes.
 */
function CalendarCaptionLabel({
  className,
  children,
  ...props
}: CaptionLabelProps) {
  const { seq, dir } = React.useContext(CalendarNavContext)
  return (
    <span {...props} className={cn("block truncate", className)}>
      <span
        key={seq}
        className={cn(
          "block truncate",
          dir !== 0 &&
            "animate-in duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 motion-reduce:animate-none",
          dir === 1 && "slide-in-from-right-2",
          dir === -1 && "slide-in-from-left-2"
        )}
      >
        {children}
      </span>
    </span>
  )
}

/**
 * Centered double-arrow header (`« ‹ November 2026 › »`) stepping by year or
 * month cleanly without absolute-positioned nav overlays.
 */
function CalendarDoubleCaption({
  calendarMonth,
  displayIndex,
  className,
  children,
}: MonthCaptionProps) {
  const { months, goToMonth, previousMonth, nextMonth, dayPickerProps } =
    useDayPicker()
  const navDisabled = Boolean(dayPickerProps.disableNavigation)
  const isFirst = displayIndex === 0
  const isLast = displayIndex === months.length - 1
  const anchorMonth = months[0]?.date ?? calendarMonth.date
  const lastDisplayedMonth = months[months.length - 1]?.date ?? anchorMonth

  const start = dayPickerProps.startMonth
  const end = dayPickerProps.endMonth
  const maxAnchorIndex = end ? monthIndex(end) - (months.length - 1) : Infinity

  const prevYearRaw = new Date(
    anchorMonth.getFullYear() - 1,
    anchorMonth.getMonth(),
    1
  )
  const nextYearRaw = new Date(
    anchorMonth.getFullYear() + 1,
    anchorMonth.getMonth(),
    1
  )
  const canPrevYear =
    !navDisabled &&
    Boolean(previousMonth) &&
    (!start || monthIndex(anchorMonth) > monthIndex(start))
  const canNextYear =
    !navDisabled &&
    Boolean(nextMonth) &&
    (!end || monthIndex(lastDisplayedMonth) < monthIndex(end))
  const prevYearTarget =
    start && monthIndex(prevYearRaw) < monthIndex(start)
      ? new Date(start.getFullYear(), start.getMonth(), 1)
      : prevYearRaw
  const nextYearTarget =
    end && monthIndex(nextYearRaw) > maxAnchorIndex
      ? new Date(
          Math.floor(maxAnchorIndex / 12),
          ((maxAnchorIndex % 12) + 12) % 12,
          1
        )
      : nextYearRaw

  return (
    <div
      data-slot="calendar-header"
      className={cn(
        "flex h-8 w-full items-center justify-between gap-1 pointer-coarse:h-10",
        className
      )}
    >
      {isFirst ? (
        <div className="inline-flex items-center gap-0.5 pointer-coarse:gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rdp-button_previous size-7 text-muted-foreground not-disabled:not-aria-disabled:hover:text-foreground pointer-coarse:size-10"
            aria-label="Previous year"
            disabled={!canPrevYear}
            onClick={() => goToMonth(prevYearTarget)}
          >
            <ChevronsLeftIcon
              className="size-3.5 pointer-coarse:size-4"
              aria-hidden
            />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rdp-button_previous size-7 text-muted-foreground not-disabled:not-aria-disabled:hover:text-foreground pointer-coarse:size-10"
            aria-label="Previous month"
            disabled={navDisabled || !previousMonth}
            onClick={() => previousMonth && goToMonth(previousMonth)}
          >
            <ChevronLeftIcon
              className="size-3.5 pointer-coarse:size-4"
              aria-hidden
            />
          </Button>
        </div>
      ) : (
        <span
          className="inline-flex w-[58px] shrink-0 pointer-coarse:w-[84px]"
          aria-hidden="true"
        />
      )}

      <div className="min-w-0 overflow-hidden px-1 text-center text-sm font-medium tabular-nums select-none">
        {children}
      </div>

      {isLast ? (
        <div className="inline-flex items-center gap-0.5 pointer-coarse:gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rdp-button_next size-7 text-muted-foreground not-disabled:not-aria-disabled:hover:text-foreground pointer-coarse:size-10"
            aria-label="Next month"
            disabled={navDisabled || !nextMonth}
            onClick={() => nextMonth && goToMonth(nextMonth)}
          >
            <ChevronRightIcon
              className="size-3.5 pointer-coarse:size-4"
              aria-hidden
            />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rdp-button_next size-7 text-muted-foreground not-disabled:not-aria-disabled:hover:text-foreground pointer-coarse:size-10"
            aria-label="Next year"
            disabled={!canNextYear}
            onClick={() => goToMonth(nextYearTarget)}
          >
            <ChevronsRightIcon
              className="size-3.5 pointer-coarse:size-4"
              aria-hidden
            />
          </Button>
        </div>
      ) : (
        <span
          className="inline-flex w-[58px] shrink-0 pointer-coarse:w-[84px]"
          aria-hidden="true"
        />
      )}
    </div>
  )
}

function CalendarDropdown({
  options = [],
  value,
  onChange,
  disabled,
  name,
  "aria-label": ariaLabel,
}: DropdownProps) {
  const items = React.useMemo(
    () =>
      options.map((option) => ({
        value: String(option.value),
        label: option.label,
      })),
    [options]
  )
  const stringValue = value === undefined ? "" : String(value)

  return (
    <Select
      value={stringValue}
      items={items}
      disabled={disabled}
      name={name}
      onValueChange={(next) => {
        if (next === null || !onChange) return
        onChange({
          target: { value: next },
        } as React.ChangeEvent<HTMLSelectElement>)
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={ariaLabel}
        className="h-7 gap-1 px-2 text-xs font-medium tabular-nums pointer-coarse:h-10"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        align="center"
        alignItemWithTrigger={false}
        className="max-h-60 min-w-22"
      >
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={String(option.value)}
            disabled={option.disabled}
            className="text-xs tabular-nums"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const DOUBLE_NAV_COMPONENTS = {
  Root: CalendarRoot,
  Chevron: CalendarChevron,
  DayButton: CalendarDayButton,
  WeekNumber: CalendarWeekNumber,
  Weeks: CalendarWeeks,
  CaptionLabel: CalendarCaptionLabel,
  MonthCaption: CalendarDoubleCaption,
  Nav: EmptyNav,
  Dropdown: CalendarDropdown,
}

const STANDARD_COMPONENTS = {
  Root: CalendarRoot,
  Chevron: CalendarChevron,
  DayButton: CalendarDayButton,
  WeekNumber: CalendarWeekNumber,
  Weeks: CalendarWeeks,
  Dropdown: CalendarDropdown,
}

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  fixedWeeks = true,
  weekStartsOn = 1,
  captionLayout = "label",
  navStyle = "double",
  buttonVariant = "ghost",
  monthTransition,
  locale,
  formatters,
  components,
  startMonth,
  endMonth,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: React.ComponentProps<typeof Button>["variant"]
  /** "double" renders `« ‹ Month YYYY › »` (default when captionLayout="label"). */
  navStyle?: "double" | "arrows"
  /** Optional directional slide+fade state when navigating between months. */
  monthTransition?: CalendarMonthTransition
}) {
  const defaultClassNames = getDefaultClassNames()
  const useDoubleNav =
    captionLayout === "label" && navStyle === "double" && !props.hideNavigation
  const baseComponents = useDoubleNav
    ? DOUBLE_NAV_COMPONENTS
    : STANDARD_COMPONENTS
  const mergedComponents = React.useMemo(
    () => (components ? { ...baseComponents, ...components } : baseComponents),
    [baseComponents, components]
  )

  const anchor = selectedAnchorDate(
    "selected" in props ? props.selected : undefined
  )
  const baseStart = startMonth ?? DEFAULT_START_MONTH
  const baseEnd = endMonth ?? DEFAULT_END_MONTH
  // Never clamp out a pre-existing selected date that falls outside default or tightened bounds.
  const resolvedStartMonth =
    baseStart && anchor && anchor < baseStart ? anchor : baseStart
  const resolvedEndMonth =
    baseEnd && anchor && anchor > baseEnd ? anchor : baseEnd
  const localeCode = locale?.code ?? "en-US"
  const transitionSeq = monthTransition?.seq ?? 0
  const transitionDir = monthTransition?.dir ?? 0
  const navTransition = React.useMemo<CalendarMonthTransition>(
    () => ({ seq: transitionSeq, dir: transitionDir }),
    [transitionSeq, transitionDir]
  )

  return (
    <CalendarNavContext.Provider value={navTransition}>
      <DayPicker
      showOutsideDays={showOutsideDays}
      fixedWeeks={fixedWeeks}
      weekStartsOn={weekStartsOn}
      className={cn(
        "group/calendar p-3 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(9)] pointer-coarse:[--cell-size:--spacing(10)]",
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className
      )}
      captionLayout={captionLayout}
      startMonth={resolvedStartMonth}
      endMonth={resolvedEndMonth}
      locale={locale}
      formatters={{
        // Local edit: deterministic Intl.DateTimeFormat instead of Date.toLocaleString().
        formatCaption: (date) =>
          new Intl.DateTimeFormat(localeCode, {
            month: "long",
            year: "numeric",
          }).format(date),
        formatMonthDropdown: (date) =>
          new Intl.DateTimeFormat(localeCode, {
            month: "short",
          }).format(date),
        formatWeekdayName: (date) =>
          new Intl.DateTimeFormat(localeCode, {
            weekday: "short",
          }).format(date),
        ...formatters,
      }}
      classNames={{
        root: cn("w-fit", defaultClassNames.root),
        months: cn(
          "relative flex flex-col gap-4 md:flex-row",
          defaultClassNames.months
        ),
        month: cn("flex w-full flex-col gap-3", defaultClassNames.month),
        nav: cn(
          "pointer-events-none absolute inset-x-0 top-0 flex h-8 w-full items-center justify-between gap-1 pointer-coarse:h-10",
          defaultClassNames.nav
        ),
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          "pointer-events-auto size-7 p-0 select-none not-disabled:not-aria-disabled:hover:text-foreground aria-disabled:opacity-(--disabled-opacity) pointer-coarse:size-10",
          defaultClassNames.button_previous
        ),
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          "pointer-events-auto size-7 p-0 select-none not-disabled:not-aria-disabled:hover:text-foreground aria-disabled:opacity-(--disabled-opacity) pointer-coarse:size-10",
          defaultClassNames.button_next
        ),
        month_caption: cn(
          useDoubleNav
            ? "flex h-8 w-full items-center justify-between pointer-coarse:h-10"
            : "flex h-8 w-full items-center justify-center px-8 pointer-coarse:h-10 pointer-coarse:px-11",
          defaultClassNames.month_caption
        ),
        dropdowns: cn(
          "flex h-8 items-center justify-center gap-1.5 text-sm font-medium pointer-coarse:h-10 pointer-coarse:gap-2",
          defaultClassNames.dropdowns
        ),
        dropdown_root: cn(
          "relative rounded-(--cell-radius)",
          defaultClassNames.dropdown_root
        ),
        caption_label: cn(
          "font-medium select-none",
          captionLayout === "label"
            ? "text-sm"
            : "flex items-center gap-1 rounded-(--cell-radius) text-sm [&>svg]:size-3.5 [&>svg]:text-muted-foreground",
          defaultClassNames.caption_label
        ),
        month_grid: cn("w-full border-collapse", defaultClassNames.month_grid),
        weekdays: cn(
          "mb-1.5 flex gap-x-[3px] border-b border-border pb-1.5",
          defaultClassNames.weekdays
        ),
        weekday: cn(
          "flex h-5 w-(--cell-size) items-center justify-center text-center text-xs leading-5 font-medium text-muted-foreground select-none",
          defaultClassNames.weekday
        ),
        week: cn("mt-1 flex w-full gap-x-[3px] first:mt-0", defaultClassNames.week),
        week_number_header: cn(
          "w-(--cell-size) select-none",
          defaultClassNames.week_number_header
        ),
        week_number: cn(
          "text-xs text-muted-foreground tabular-nums select-none",
          defaultClassNames.week_number
        ),
        day: cn(
          "group/day relative size-(--cell-size) rounded-(--cell-radius) p-0 text-center select-none [&:last-child[data-selected=true]_button]:rounded-r-(--cell-radius)",
          props.showWeekNumber
            ? "[&:nth-child(2)[data-selected=true]_button]:rounded-l-(--cell-radius)"
            : "[&:first-child[data-selected=true]_button]:rounded-l-(--cell-radius)",
          defaultClassNames.day
        ),
        range_start: cn(
          "rounded-(--cell-radius)",
          defaultClassNames.range_start
        ),
        range_middle: cn("rounded-(--cell-radius)", defaultClassNames.range_middle),
        range_end: cn(
          "rounded-(--cell-radius)",
          defaultClassNames.range_end
        ),
        today: cn("rounded-(--cell-radius)", defaultClassNames.today),
        outside: cn(
          "text-muted-foreground aria-selected:text-muted-foreground",
          defaultClassNames.outside
        ),
        disabled: cn("text-muted-foreground", defaultClassNames.disabled),
        hidden: cn("invisible", defaultClassNames.hidden),
        ...classNames,
      }}
      components={mergedComponents}
      {...props}
    />
    </CalendarNavContext.Provider>
  )
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const defaultClassNames = getDefaultClassNames()

  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus({ preventScroll: true })
  }, [modifiers.focused])

  const selectedSingle =
    modifiers.selected &&
    !modifiers.range_start &&
    !modifiers.range_end &&
    !modifiers.range_middle
  const selectedEndpoint =
    Boolean(selectedSingle) ||
    Boolean(modifiers.range_start) ||
    Boolean(modifiers.range_end)

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      data-day={formatLocalDay(day.date)}
      data-today={modifiers.today || undefined}
      data-selected-single={selectedSingle}
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      data-range-preview={Boolean(modifiers.range_preview) || undefined}
      className={cn(
        // eslint-disable-next-line no-restricted-syntax -- calendar day button owns selected/range endpoint hover fills
        "relative isolate z-10 flex size-(--cell-size) flex-col gap-1 rounded-(--cell-radius) border border-transparent text-sm leading-none font-normal tabular-nums in-data-[picking-end=true]:transition-none group-has-data-[range-preview=true]/calendar:transition-none data-[today=true]:font-semibold data-[range-preview=true]:bg-hover data-[range-preview=true]:text-foreground data-[range-preview=true]:transition-none not-disabled:not-aria-disabled:data-[range-end=true]:rounded-(--cell-radius) not-disabled:not-aria-disabled:data-[range-end=true]:bg-primary data-[range-end=true]:font-semibold not-disabled:not-aria-disabled:data-[range-end=true]:text-primary-foreground data-[range-end=true]:not-disabled:not-aria-disabled:hover:bg-primary-hover data-[range-end=true]:not-disabled:not-aria-disabled:hover:text-primary-foreground data-[range-middle=true]:bg-selected data-[range-middle=true]:text-foreground data-[range-middle=true]:not-disabled:not-aria-disabled:hover:bg-selected not-disabled:not-aria-disabled:data-[range-start=true]:rounded-(--cell-radius) not-disabled:not-aria-disabled:data-[range-start=true]:bg-primary data-[range-start=true]:font-semibold not-disabled:not-aria-disabled:data-[range-start=true]:text-primary-foreground data-[range-start=true]:not-disabled:not-aria-disabled:hover:bg-primary-hover data-[range-start=true]:not-disabled:not-aria-disabled:hover:text-primary-foreground not-disabled:not-aria-disabled:data-[selected-single=true]:bg-primary data-[selected-single=true]:font-semibold not-disabled:not-aria-disabled:data-[selected-single=true]:text-primary-foreground data-[selected-single=true]:not-disabled:not-aria-disabled:hover:bg-primary-hover data-[selected-single=true]:not-disabled:not-aria-disabled:hover:text-primary-foreground focus-visible:relative focus-visible:z-20 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo data-[selected-single=true]:focus-visible:border-transparent data-[selected-single=true]:focus-visible:ring-0 data-[selected-single=true]:focus-visible:outline-2 data-[selected-single=true]:focus-visible:outline-offset-2 data-[selected-single=true]:focus-visible:outline-foreground data-[selected-single=true]:focus-visible:outline-solid data-[range-start=true]:focus-visible:border-transparent data-[range-start=true]:focus-visible:ring-0 data-[range-start=true]:focus-visible:outline-2 data-[range-start=true]:focus-visible:outline-offset-2 data-[range-start=true]:focus-visible:outline-foreground data-[range-start=true]:focus-visible:outline-solid data-[range-end=true]:focus-visible:border-transparent data-[range-end=true]:focus-visible:ring-0 data-[range-end=true]:focus-visible:outline-2 data-[range-end=true]:focus-visible:outline-offset-2 data-[range-end=true]:focus-visible:outline-foreground data-[range-end=true]:focus-visible:outline-solid [&>span]:text-xs [&>span]:opacity-70",
        modifiers.today && !selectedEndpoint && "border-control-set-line",
        defaultClassNames.day,
        className
      )}
      {...props}
    />
  )
}

export { Calendar, CalendarDayButton }
