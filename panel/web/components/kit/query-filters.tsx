"use client"

import * as React from "react"
import {
  ArrowLeftRightIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  ListFilterIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"

import { DateField } from "@/components/kit/date-field"
import { DateRangeField } from "@/components/kit/date-range-field"
import { FilterBar } from "@/components/kit/filter-bar"
import {
  FilterFieldContext,
  FilterSheetContext,
  type FilterFieldState,
} from "@/components/kit/filter-context"
import { NumberField } from "@/components/kit/number-field"
import { OptionRow } from "@/components/kit/option-list"
import { ClearButton } from "@/components/kit/search-input"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { WidgetScroll } from "@/components/ui/scroll-area"
import {
  coerceValues,
  filterRows,
  getOperator,
  isRuleActive,
  negateRule,
  operatorsForField,
  type FilterFieldSchema,
  type FilterOperatorId,
  type FilterOption,
  type FilterRule,
} from "@/lib/filter-engine"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

export type QueryFilterField<Row = Record<string, unknown>> =
  FilterFieldSchema<Row> & {
    /** Leading icon rendered in the attribute menu and static chip anchor. */
    readonly icon?: React.ReactNode
  }

type Stage = "operator" | "value"

/** A chip segment: the filter pill's frame (FilterField), joined side by side. */
const SEGMENT =
  "inline-flex h-8 min-w-0 shrink-0 items-center gap-1.5 border px-2.5 text-sm whitespace-nowrap transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none pointer-coarse:h-10 in-data-[sheet=true]:h-10 [&_svg]:size-3.5 [&_svg]:shrink-0"
/** Unset (an incomplete rule): the quiet pill. Set: the filled pill. */
const SEGMENT_OFF =
  "border-input bg-control [&:is(button)]:hover:bg-control-hover [&:is(button)]:aria-expanded:bg-control-hover"
const SEGMENT_ON =
  "border-control-set-line bg-control-set [&:is(button)]:hover:bg-control-set-hover [&:is(button)]:aria-expanded:bg-control-set-hover"
const SEGMENT_BUTTON =
  "cursor-pointer focus-visible:relative focus-visible:z-10 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo"
/** The kit's list popup (`select-content`): as wide as its longest row. */
const LIST_POPUP =
  "w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-(--anchor-width) gap-1 p-1"
const OPTION_KINDS = new Set(["select", "multiselect", "boolean"])
const BOOLEAN_OPTIONS: readonly FilterOption[] = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
]

function makeRuleId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function optionsOf<Row>(field: QueryFilterField<Row>) {
  return field.kind === "boolean"
    ? (field.options ?? BOOLEAN_OPTIONS)
    : (field.options ?? [])
}

/**
 * The keys of a popup list (search + options), on the popup's root:
 * ArrowUp / ArrowDown / Home / End move over the enabled options (ArrowDown
 * from the search enters the list, ArrowUp from the first option returns to
 * it); Enter in the search picks the first match; Escape and Tab close and
 * let focus move on (matching OptionList / Base UI Popover). Enter / Space
 * on an option are the button's own.
 */
function moveInList(event: React.KeyboardEvent<HTMLElement>) {
  const popup = event.currentTarget
  const all = Array.from(
    popup.querySelectorAll<HTMLElement>('button[role="option"]:not([disabled])')
  )
  const search = popup.querySelector<HTMLInputElement>('input[type="search"]')
  const list = popup.querySelector<HTMLElement>('[role="listbox"]')
  const inSearch = search !== null && event.target === search
  if (inSearch && event.key === "Enter") {
    event.preventDefault()
    all[0]?.click()
    return
  }
  const at = all.indexOf(document.activeElement as HTMLElement)
  const inList = at !== -1
  // Home / End outside the option list (e.g. in the search input) stay native.
  if (!inList && (event.key === "Home" || event.key === "End")) return
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"]
  if (!keys.includes(event.key)) return
  if (!all.length) return
  event.preventDefault()
  if (list) {
    delete list.dataset.ptr
    list.dataset.kbd = "true"
  }
  if (event.key === "ArrowUp" && at <= 0 && search) {
    search.focus()
    return
  }
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? all.length - 1
        : event.key === "ArrowDown"
          ? Math.min(all.length - 1, at + 1)
          : Math.max(0, at - 1)
  all[next]?.focus()
}

const firstOption = (popup: HTMLElement | null) =>
  popup?.querySelector<HTMLElement>(
    'button[role="option"][aria-selected="true"]:not([disabled])'
  ) ??
  popup?.querySelector<HTMLElement>(
    'button[role="option"][data-default="true"]:not([disabled])'
  ) ??
  popup?.querySelector<HTMLElement>('button[role="option"]:not([disabled])') ??
  true

function Dot({ className }: { className?: string }) {
  return className ? (
    <span
      aria-hidden="true"
      className={cn("size-2 shrink-0 rounded-full", className)}
    />
  ) : null
}

/* -------------------------------------------------------------------------- */
/* Value editors */
/* -------------------------------------------------------------------------- */

/** Select / multiselect / boolean: the kit's option rows, with counts. */
function OptionsEditor<Row>({
  field,
  operatorId,
  values,
  counts,
  onCommit,
  onClose,
  onHoldWidth,
}: {
  field: QueryFilterField<Row>
  operatorId: FilterOperatorId
  values: readonly string[]
  counts?: Record<string, number>
  onCommit: (next: string[]) => void
  onClose: () => void
  onHoldWidth?: () => void
}) {
  const [query, setQuery] = React.useState("")
  const searchRef = React.useRef<HTMLInputElement>(null)
  const options = optionsOf(field)
  const multi = getOperator(operatorId)?.arity === "multi"
  // A count of 0 rules an option out only where picking it narrows.
  const narrows = operatorId === "is" || operatorId === "any_of"
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? options.filter((o) => o.label.toLowerCase().includes(needle))
    : options
  const picked = new Set(values)

  return (
    <div data-slot="filter-editor" onKeyDown={moveInList}>
      {options.length > 6 ? (
        <div
          data-slot="select-header"
          className="-mx-1 mb-1 border-b border-border px-1.5 pt-0.5 pb-1.5"
        >
          <div className="relative">
            <SearchIcon
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              ref={searchRef}
              // eslint-disable-next-line no-restricted-syntax -- the list's own filter
              type="search"
              size={1}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                onHoldWidth?.()
                setQuery(e.target.value)
              }}
              placeholder={`Search ${field.label.toLowerCase()}...`}
              aria-label={`Search ${field.label}`}
              className={cn(
                "h-8 pl-8 text-sm shadow-none pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden",
                query ? "pr-8" : "pr-2.5"
              )}
            />
            <ClearButton
              aria-label="Clear search"
              aria-hidden={!query || undefined}
              tabIndex={query ? 0 : -1}
              onClick={() => {
                if (!query) return
                onHoldWidth?.()
                setQuery("")
                searchRef.current?.focus()
              }}
              className={cn(
                "absolute top-1/2 right-[3px] -translate-y-1/2",
                query
                  ? "scale-100 opacity-100"
                  : "pointer-events-none scale-75 opacity-0"
              )}
            />
          </div>
        </div>
      ) : null}
      <WidgetScroll scrollable={shown.length > 8}>
        <ul
          role="listbox"
          aria-label={field.label}
          aria-multiselectable={multi || undefined}
          className="grid gap-0.5"
        >
          {shown.map((option) => {
            const selected = picked.has(option.value)
            const count = counts ? (counts[option.value] ?? 0) : option.count
            return (
              <OptionRow
                key={option.value}
                mark={multi ? "box" : "tick"}
                selected={selected}
                disabled={narrows && count === 0 && !selected}
                aria-label={
                  count !== undefined
                    ? `${option.label}, ${num(count)}`
                    : option.label
                }
                label={
                  <span className="flex min-w-0 items-center gap-2">
                    <Dot className={option.dotClass} />
                    <span className="truncate">{option.label}</span>
                  </span>
                }
                hint={count}
                onSelect={() => {
                  if (!multi) {
                    onCommit([option.value])
                    onClose()
                  } else {
                    onHoldWidth?.()
                    onCommit(
                      selected
                        ? values.filter((v) => v !== option.value)
                        : [...values, option.value]
                    )
                  }
                }}
              />
            )
          })}
        </ul>
        {shown.length === 0 ? (
          <p className="px-3 py-5 text-center text-xs text-muted-foreground">
            No matches
          </p>
        ) : null}
      </WidgetScroll>
    </div>
  )
}

const TOUCH_NUMBER =
  "pointer-coarse:[&_[data-slot=number-field-group]]:h-10 pointer-coarse:[&_[data-slot=number-field-decrement]]:w-10 pointer-coarse:[&_[data-slot=number-field-increment]]:w-10 pointer-coarse:[&_[data-slot=number-field-input]]:text-base"

/** Text or number, one value or a range: drafts, applied with Enter or Apply. */
function InputEditor<Row>({
  field,
  range,
  values,
  onCommit,
  onClose,
}: {
  field: QueryFilterField<Row>
  range: boolean
  values: readonly string[]
  onCommit: (next: string[]) => void
  onClose: () => void
}) {
  const [draft, setDraft] = React.useState<string[]>(
    range ? [values[0] ?? "", values[1] ?? ""] : [values[0] ?? ""]
  )
  const ready = draft.every((v) => v.trim() !== "")
  const input = (at: number, label: string) =>
    field.kind === "number" ? (
      <NumberField
        key={at}
        value={draft[at] === "" ? null : Number(draft[at])}
        onValueChange={(v) =>
          setDraft((d) => d.map((x, i) => (i === at ? (v === null ? "" : String(v)) : x)))
        }
        unit={field.unit}
        placeholder={field.placeholder}
        aria-label={label}
        className={cn(
          range ? "w-full min-w-0" : "min-w-0 flex-1",
          TOUCH_NUMBER
        )}
      />
    ) : (
      <Input
        key={at}
        autoFocus
        value={draft[at]}
        onChange={(e) =>
          setDraft((d) => d.map((x, i) => (i === at ? e.target.value : x)))
        }
        placeholder={field.placeholder ?? `Enter ${field.label.toLowerCase()}...`}
        aria-label={label}
        className={
          range
            ? "h-8 w-full min-w-0 pointer-coarse:h-10 pointer-coarse:text-base"
            : "h-8 min-w-0 flex-1 pointer-coarse:h-10 pointer-coarse:text-base"
        }
      />
    )
  return (
    <form
      data-slot="filter-editor"
      className="flex w-80 max-w-full flex-col gap-2 p-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        onCommit(draft.map((v) => v.trim()))
        onClose()
      }}
    >
      <div
        className={
          range
            ? "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2"
            : "flex items-center gap-2"
        }
      >
        {input(0, range ? `${field.label} from` : field.label)}
        {range ? (
          <>
            <span className="text-xs text-muted-foreground">to</span>
            {input(1, `${field.label} to`)}
          </>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!ready}>
          Apply
        </Button>
      </div>
    </form>
  )
}

/* -------------------------------------------------------------------------- */
/* Joined filter chip (`Field | Operator | Value | ⋮`) */
/* -------------------------------------------------------------------------- */

function FilterChip<Row>({
  rule,
  index,
  focused,
  field,
  counts,
  autoOpen,
  onAutoOpen,
  onFocusIndex,
  onUpdate,
  onDuplicate,
  onRemove,
}: {
  rule: FilterRule
  index: number
  focused: boolean
  field: QueryFilterField<Row>
  counts?: Record<string, number>
  autoOpen: { stage: Stage; seq: number } | null
  onAutoOpen: (stage: Stage) => void
  onFocusIndex: (index: number) => void
  onUpdate: (next: FilterRule) => void
  onDuplicate: () => void
  onRemove: () => void
  /** Read by FilterBar to count the set filters. */
  active: boolean
}) {
  const inSheet = React.useContext(FilterSheetContext)
  const [opOpen, setOpOpen] = React.useState(false)
  const [valOpen, setValOpen] = React.useState(false)
  const [valMinWidth, setValMinWidth] = React.useState<number | null>(null)
  // Bumped as the value popup opens: fresh drafts, never reset mid-exit.
  const [session, setSession] = React.useState(0)
  const opPopup = React.useRef<HTMLDivElement>(null)
  const valPopup = React.useRef<HTMLDivElement>(null)
  const valueSegment = React.useRef<HTMLDivElement>(null)

  const op = getOperator(rule.operator)
  const set = isRuleActive(rule)
  const tone = set ? SEGMENT_ON : SEGMENT_OFF
  const hasValue = Boolean(op && op.arity !== "none")
  const dateValue = hasValue && field.kind === "date"
  const optionValue = OPTION_KINDS.has(field.kind)
  const optionSearch = optionValue && optionsOf(field).length > 6

  const holdValWidth = React.useCallback(() => {
    const width = valPopup.current?.offsetWidth ?? 0
    if (width > 0)
      setValMinWidth((prev) => (prev !== null && prev >= width ? prev : width))
  }, [])

  React.useEffect(() => {
    if (!valOpen || !optionValue) return
    const raf = window.requestAnimationFrame(holdValWidth)
    return () => window.cancelAnimationFrame(raf)
  }, [valOpen, optionValue, holdValWidth])

  const openValue = (next: boolean) => {
    if (next) setSession((s) => s + 1)
    setValOpen(next)
  }

  // Auto-advance: Attribute -> Operator -> Value. Each request has its own
  // number, so asking again (a new operator) opens again.
  const [seen, setSeen] = React.useState<number | null>(null)
  if (autoOpen && autoOpen.seq !== seen) {
    setSeen(autoOpen.seq)
    if (autoOpen.stage === "operator") setOpOpen(true)
    else if (hasValue && !dateValue) {
      setSession((s) => s + 1)
      setValOpen(true)
    }
  }
  // A date's value is the kit's DateField: open it as a click would.
  const dateSeq = autoOpen?.stage === "value" && dateValue ? autoOpen.seq : null
  React.useEffect(() => {
    if (dateSeq !== null)
      valueSegment.current?.querySelector<HTMLElement>("button")?.click()
  }, [dateSeq])

  const byValue = new Map(optionsOf(field).map((o) => [o.value, o]))
  const unit = field.unit ? ` ${field.unit}` : ""
  const show = (v: string) =>
    field.kind === "number" && v !== "" && !Number.isNaN(Number(v))
      ? `${num(Number(v))}${unit}`
      : `${v}${unit}`

  const valueLabel = () => {
    if (rule.values.length === 0) {
      return <span className="text-muted-foreground">{field.placeholder ?? "pick..."}</span>
    }
    if (op?.arity === "range") {
      if (!rule.values[0]?.trim() || !rule.values[1]?.trim()) {
        return (
          <span className="text-muted-foreground tabular-nums">
            {rule.values[0]?.trim()
              ? `${show(rule.values[0])} – ...`
              : (field.placeholder ?? "pick...")}
          </span>
        )
      }
      return (
        <span className="font-medium text-foreground tabular-nums">
          {show(rule.values[0])} – {show(rule.values[1])}
        </span>
      )
    }
    if (OPTION_KINDS.has(field.kind)) {
      const first = byValue.get(rule.values[0])
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <Dot className={first?.dotClass} />
          <span className="max-w-40 truncate font-medium text-foreground">
            {first?.label ?? rule.values[0]}
          </span>
          {rule.values.length > 1 ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              +{rule.values.length - 1}
            </span>
          ) : null}
        </span>
      )
    }
    return (
      <span
        className={cn(
          "max-w-40 truncate font-medium text-foreground",
          field.kind !== "text" && "tabular-nums"
        )}
      >
        {show(rule.values[0])}
      </span>
    )
  }

  const commit = (values: string[]) => onUpdate({ ...rule, values })
  const negated = negateRule(rule, field)
  const dateState: FilterFieldState = {
    label: field.placeholder ?? "pick a date",
    active: set,
    clearable: false,
    anchorRef: valueSegment,
    valueOnly: true,
  }

  return (
    <div
      role="group"
      aria-label={`${field.label} filter`}
      data-slot="filter-chip"
      data-rule-id={rule.id}
      data-index={index}
      data-active={set ? "true" : undefined}
      data-incomplete={rule.operator === null ? "true" : undefined}
      data-sheet={inSheet ? "true" : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusIndex(index)
      }}
      className={cn(
        "flex max-w-full min-w-0 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-halo",
        inSheet && "w-full"
      )}
    >
      <div
        data-slot="filter-chip-field"
        className={cn(
          SEGMENT,
          tone,
          "cursor-default rounded-l-lg text-foreground [&_svg]:text-muted-foreground"
        )}
      >
        {field.icon}
        <span className="truncate">{field.label}</span>
      </div>

      <Popover open={opOpen} onOpenChange={setOpOpen}>
        <PopoverTrigger
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && !opOpen) {
              event.preventDefault()
              setOpOpen(true)
            }
          }}
          render={
            <button
              type="button"
              data-slot="filter-operator"
              aria-label={`${field.label} condition`}
              aria-haspopup="listbox"
              className={cn(
                SEGMENT,
                tone,
                SEGMENT_BUTTON,
                "rounded-none border-l-0",
                op ? "text-muted-foreground" : "text-foreground",
                inSheet && !hasValue && "flex-1"
              )}
            />
          }
        >
          {op?.label ?? "pick a condition"}
        </PopoverTrigger>
        <PopoverContent
          ref={opPopup}
          aria-label={`${field.label} condition`}
          align="start"
          sideOffset={6}
          data-slot="select-content"
          initialFocus={() => firstOption(opPopup.current)}
          className={LIST_POPUP}
        >
          <ul
            role="listbox"
            aria-label={`${field.label} conditions`}
            className="grid gap-0.5"
            onKeyDown={moveInList}
          >
            {operatorsForField(field).map((next) => (
              <OptionRow
                key={next.id}
                mark="tick"
                selected={next.id === rule.operator}
                data-default={
                  next.id === field.defaultOperator ? "true" : undefined
                }
                label={next.label}
                onSelect={() => {
                  const values = coerceValues(rule.values, next.arity)
                  const updated = { ...rule, operator: next.id, values }
                  onUpdate(updated)
                  setOpOpen(false)
                  if (next.arity !== "none" && !isRuleActive(updated))
                    onAutoOpen("value")
                }}
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>

      {dateValue && op ? (
        <div
          ref={valueSegment}
          data-slot="filter-value"
          className={cn(
            SEGMENT,
            tone,
            "rounded-none border-l-0 px-0 has-[:focus-visible]:relative has-[:focus-visible]:z-10 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-halo",
            set
              ? "hover:bg-control-set-hover has-[[aria-expanded=true]]:bg-control-set-hover"
              : "hover:bg-control-hover has-[[aria-expanded=true]]:bg-control-hover",
            inSheet && "flex-1"
          )}
        >
          <FilterFieldContext value={dateState}>
            {op.arity === "range" ? (
              <DateRangeField
                aria-label={`${field.label} value`}
                value={{ from: rule.values[0] ?? "", to: rule.values[1] ?? "" }}
                onChange={(v) => commit(v.from && v.to ? [v.from, v.to] : [])}
              />
            ) : (
              <DateField
                aria-label={`${field.label} value`}
                value={rule.values[0] ?? ""}
                onChange={(v) => commit(v ? [v] : [])}
              />
            )}
          </FilterFieldContext>
        </div>
      ) : hasValue && op ? (
        <Popover
          open={valOpen}
          onOpenChange={openValue}
          onOpenChangeComplete={(next) => {
            if (!next) setValMinWidth(null)
          }}
        >
          <PopoverTrigger
            onKeyDown={(event) => {
              if (optionValue && event.key === "ArrowDown" && !valOpen) {
                event.preventDefault()
                openValue(true)
              }
            }}
            render={
              <button
                type="button"
                data-slot="filter-value"
                aria-label={`${field.label} value`}
                aria-haspopup={optionValue ? "listbox" : "dialog"}
                className={cn(
                  SEGMENT,
                  tone,
                  SEGMENT_BUTTON,
                  "rounded-none border-l-0",
                  inSheet && "flex-1"
                )}
              />
            }
          >
            {valueLabel()}
          </PopoverTrigger>
          <PopoverContent
            ref={valPopup}
            aria-label={`${field.label} value`}
            align="start"
            sideOffset={6}
            data-slot="select-content"
            initialFocus={
              optionValue
                ? () =>
                    valPopup.current?.querySelector<HTMLElement>(
                      'input[type="search"]'
                    ) ?? firstOption(valPopup.current)
                : () => {
                    const inputs = Array.from(
                      valPopup.current?.querySelectorAll<HTMLInputElement>(
                        'input[data-slot="number-field-input"], input:not([type="hidden"]):not([type="number"])'
                      ) ?? []
                    )
                    return inputs.find((el) => !el.value) ?? inputs[0] ?? true
                  }
            }
            style={
              valMinWidth
                ? {
                    minWidth: optionSearch
                      ? `max(var(--anchor-width), 13rem, ${valMinWidth}px)`
                      : `max(var(--anchor-width), ${valMinWidth}px)`,
                  }
                : undefined
            }
            className={cn(
              LIST_POPUP,
              optionSearch && "min-w-[max(var(--anchor-width),13rem)]"
            )}
          >
            {optionValue ? (
              <OptionsEditor
                key={session}
                field={field}
                operatorId={op.id}
                values={rule.values}
                counts={counts}
                onCommit={commit}
                onClose={() => setValOpen(false)}
                onHoldWidth={holdValWidth}
              />
            ) : (
              <InputEditor
                key={`${session}:${op.arity}`}
                field={field}
                range={op.arity === "range"}
                values={rule.values}
                onCommit={commit}
                onClose={() => setValOpen(false)}
              />
            )}
          </PopoverContent>
        </Popover>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              data-slot="filter-actions"
              aria-label={`${field.label} filter actions`}
              className={cn(
                SEGMENT,
                tone,
                SEGMENT_BUTTON,
                "w-8 justify-center rounded-r-lg border-l-0 px-0 text-muted-foreground hover:text-foreground pointer-coarse:w-10 in-data-[sheet=true]:w-10"
              )}
            />
          }
        >
          <EllipsisVerticalIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="min-w-36">
          <DropdownMenuItem onClick={onDuplicate}>
            <CopyIcon aria-hidden />
            Duplicate
          </DropdownMenuItem>
          {negated ? (
            <DropdownMenuItem onClick={() => onUpdate(negated)}>
              <ArrowLeftRightIcon aria-hidden />
              Negate
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onRemove}>
            <Trash2Icon aria-hidden />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** The "Filters" pill that adds a rule: picks the attribute. */
function AddFilter<Row>({
  fields,
  label,
  onPick,
  triggerRef,
}: {
  fields: readonly QueryFilterField<Row>[]
  label: string
  onPick: (field: QueryFilterField<Row>) => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
}) {
  const inSheet = React.useContext(FilterSheetContext)
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [minWidth, setMinWidth] = React.useState<number | null>(null)
  const popup = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? fields.filter((f) => f.label.toLowerCase().includes(needle))
    : fields
  const search = fields.length > 6
  const holdWidth = React.useCallback(() => {
    const width = popup.current?.offsetWidth ?? 0
    if (width > 0)
      setMinWidth((prev) => (prev !== null && prev >= width ? prev : width))
  }, [])
  React.useEffect(() => {
    if (!open || !search) return
    const raf = window.requestAnimationFrame(holdWidth)
    return () => window.cancelAnimationFrame(raf)
  }, [open, search, holdWidth])
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setQuery("")
          setMinWidth(null)
        }
      }}
    >
      <PopoverTrigger
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault()
            setOpen(true)
          }
        }}
        render={
          <button
            ref={triggerRef}
            type="button"
            data-slot="filters-add"
            aria-haspopup="listbox"
            className={cn(
              SEGMENT,
              SEGMENT_OFF,
              SEGMENT_BUTTON,
              "rounded-lg text-muted-foreground hover:text-foreground aria-expanded:text-foreground",
              inSheet && "h-10 w-full justify-center"
            )}
          />
        }
      >
        <ListFilterIcon aria-hidden />
        {inSheet ? "Add filter" : label}
      </PopoverTrigger>
      <PopoverContent
        ref={popup}
        aria-label="Add a filter"
        align="start"
        sideOffset={6}
        data-slot="select-content"
        initialFocus={() =>
          popup.current?.querySelector<HTMLElement>("input") ??
          firstOption(popup.current)
        }
        style={
          minWidth
            ? {
                minWidth: search
                  ? `max(var(--anchor-width), 13rem, ${minWidth}px)`
                  : `max(var(--anchor-width), ${minWidth}px)`,
              }
            : undefined
        }
        className={cn(
          LIST_POPUP,
          search && "min-w-[max(var(--anchor-width),13rem)]"
        )}
        onKeyDown={moveInList}
      >
        {search ? (
          <div
            data-slot="select-header"
            className="-mx-1 mb-1 border-b border-border px-1.5 pt-0.5 pb-1.5"
          >
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                ref={searchRef}
                // eslint-disable-next-line no-restricted-syntax -- the list's own filter
                type="search"
                size={1}
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => {
                  holdWidth()
                  setQuery(e.target.value)
                }}
                placeholder="Search attributes..."
                aria-label="Search attributes"
                className={cn(
                  "h-8 pl-8 text-sm shadow-none pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden",
                  query ? "pr-8" : "pr-2.5"
                )}
              />
              <ClearButton
                aria-label="Clear search"
                aria-hidden={!query || undefined}
                tabIndex={query ? 0 : -1}
                onClick={() => {
                  if (!query) return
                  holdWidth()
                  setQuery("")
                  searchRef.current?.focus()
                }}
                className={cn(
                  "absolute top-1/2 right-[3px] -translate-y-1/2",
                  query
                    ? "scale-100 opacity-100"
                    : "pointer-events-none scale-75 opacity-0"
                )}
              />
            </div>
          </div>
        ) : null}
        <WidgetScroll scrollable={shown.length > 8}>
          <ul
            role="listbox"
            aria-label="Filter attributes"
            className="grid gap-0.5"
          >
            {shown.map((field) => (
              <OptionRow
                key={field.id}
                mark="tick"
                selected={false}
                aria-label={field.label}
                label={
                  <span className="flex min-w-0 items-center gap-2 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
                    {field.icon}
                    <span className="truncate">{field.label}</span>
                  </span>
                }
                onSelect={() => {
                  setOpen(false)
                  onPick(field)
                }}
              />
            ))}
          </ul>
          {shown.length === 0 ? (
            <p className="px-3 py-5 text-center text-xs text-muted-foreground">
              No matches
            </p>
          ) : null}
        </WidgetScroll>
      </PopoverContent>
    </Popover>
  )
}

/* -------------------------------------------------------------------------- */
/* QueryFilters */
/* -------------------------------------------------------------------------- */

/**
 * Precise, operator-based filters for a list (is / is not / any of / none of,
 * numbers and ranges, dates, is empty), as a `FilterBar` of joined chips.
 * Reach for it where a question needs operators; a plain list of picks is a
 * `FilterBar` of `FilterField` pills. Matching, counting and the URL form
 * live in `lib/filter-engine.ts` (`filterRows`, `serializeFilterRules`).
 *
 * - At rest: the search (`leading`) and one quiet `Filters` pill. Picking an
 * attribute adds a chip (`Field | Operator | Value | ⋮`) and always opens its
 * operator picker first, then its value picker.
 * - The chips are the filter pills' frame (h-8, h-10 on touch); a set rule is
 * filled, an incomplete one quiet. Lists are the kit's option rows with
 * counts, a search past 6 options; numbers use `NumberField`, dates
 * `DateField` / `DateRangeField`.
 * - Rules on different fields narrow together (AND); one rule's picks widen
 * (OR). Counts: pass `rows` to count in the browser, or give each option
 * its `count` (from the server, e.g. `filterRows`' counts).
 * - Reset (the FilterBar's) clears the rules, or calls `onClear` (e.g. to
 * clear the search too; `active` then says how many things are set).
 * Below `sm` the chips open in FilterBar's sheet.
 * - Keyboard: the chips are a toolbar: Arrow keys / Home / End move between
 * them, Delete / Backspace removes one; ArrowDown on a closed listbox
 * trigger opens it; in a popup Arrow keys / Home / End move, Enter in its
 * search picks the first match, and Escape / Tab close it.
 */
export function QueryFilters<Row = Record<string, unknown>>({
  fields,
  rules,
  onChange,
  rows,
  ruleCounts,
  leading,
  trailing,
  addLabel = "Filters",
  active,
  onClear,
  className,
}: {
  fields: readonly QueryFilterField<Row>[]
  rules: readonly FilterRule[]
  onChange: (next: FilterRule[]) => void
  /** Optional dataset for live self-excluding cross-facet option counts. */
  rows?: readonly Row[]
  /** Optional server-computed per-rule counts keyed by `rule.id` (reflects sibling rules on the same field). */
  ruleCounts?: Record<string, Record<string, number>>
  /** The search (`SearchInput`), first in the bar. */
  leading?: React.ReactNode
  /** Optional trailing toolbar control (e.g. `Columns` button). */
  trailing?: React.ReactNode
  addLabel?: string
  /** @deprecated Reset is the FilterBar's; ignored. */
  clearLabel?: string
  /** How many things are set (rules and search) for Reset; defaults to the set rules. */
  active?: number
  /** Reset; defaults to clearing the rules. */
  onClear?: () => void
  className?: string
}) {
  const [autoOpen, setAutoOpen] = React.useState<{
    ruleId: string
    stage: Stage
    seq: number
  } | null>(null)
  const [focusedIndex, setFocusedIndex] = React.useState(0)
  const toolbarRef = React.useRef<HTMLDivElement>(null)
  const addRef = React.useRef<HTMLButtonElement>(null)

  const fieldMap = React.useMemo(
    () => new Map(fields.map((f) => [f.id, f])),
    [fields]
  )
  const computed = React.useMemo(
    () => (rows ? filterRows(rows, rules, fields) : undefined),
    [rows, rules, fields]
  )

  const focusChip = (at: number) => {
    setFocusedIndex(at)
    requestAnimationFrame(() => {
      const target =
        (
          addRef.current?.parentElement ?? toolbarRef.current
        )?.querySelector<HTMLElement>(
          `[data-slot="filter-chip"][data-index="${at}"]`
        ) ?? addRef.current
      target?.focus()
    })
  }

  const addAttribute = (field: QueryFilterField<Row>) => {
    const id = makeRuleId()
    onChange([
      ...rules,
      { id, field: field.id, operator: null, values: [] },
    ])
    setAutoOpen((prev) => ({
      ruleId: id,
      stage: "operator",
      seq: (prev?.seq ?? 0) + 1,
    }))
  }

  const removeRule = (id: string) => {
    const at = rules.findIndex((r) => r.id === id)
    const next = rules.filter((r) => r.id !== id)
    onChange(next)
    if (next.length > 0) {
      focusChip(Math.min(at, next.length - 1))
    } else {
      setFocusedIndex(0)
      requestAnimationFrame(() => addRef.current?.focus())
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.dataset.slot !== "filter-chip") return
    const at = Number(target.dataset.index ?? 0)
    const n = rules.length
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault()
      const rule = rules[at]
      if (rule) removeRule(rule.id)
      return
    }
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % n
        : event.key === "ArrowLeft"
          ? (at - 1 + n) % n
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? n - 1
              : null
    if (next === null) return
    event.preventDefault()
    focusChip(next)
  }

  const roving = Math.min(focusedIndex, Math.max(0, rules.length - 1))
  const setCount = rules.filter(isRuleActive).length

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Query filters"
      data-slot="query-filters"
      onKeyDown={onKeyDown}
      className={cn("flex w-full min-w-0 items-start gap-2", className)}
    >
      <FilterBar
        search={leading}
        active={active ?? setCount}
        onClear={onClear ?? (() => onChange([]))}
        onClearFields={() => onChange([])}
        className="flex-1"
      >
        {rules.map((rule, index) => {
          const field = fieldMap.get(rule.field)
          if (!field) return null
          const ruleActive = isRuleActive(rule)
          const chipCounts = computed
            ? ruleActive
              ? computed.ruleCounts[rule.id]
              : computed.matchedCounts[field.id]
            : ruleCounts?.[rule.id]
          return (
            <FilterChip
              key={rule.id}
              active={ruleActive}
              rule={rule}
              index={index}
              focused={index === roving}
              field={field}
              counts={chipCounts}
              autoOpen={autoOpen?.ruleId === rule.id ? autoOpen : null}
              onAutoOpen={(stage) =>
                setAutoOpen((prev) => ({
                  ruleId: rule.id,
                  stage,
                  seq: (prev?.seq ?? 0) + 1,
                }))
              }
              onFocusIndex={setFocusedIndex}
              onUpdate={(next) =>
                onChange(rules.map((r) => (r.id === rule.id ? next : r)))
              }
              onDuplicate={() => {
                const next = [...rules]
                next.splice(index + 1, 0, { ...rule, id: makeRuleId() })
                onChange(next)
              }}
              onRemove={() => removeRule(rule.id)}
            />
          )
        })}
        <AddFilter
          fields={fields}
          label={addLabel}
          onPick={addAttribute}
          triggerRef={addRef}
        />
      </FilterBar>
      {trailing ? (
        <div className="flex shrink-0 items-center gap-2">{trailing}</div>
      ) : null}
    </div>
  )
}
