"use client"

import { useId, useMemo } from "react"

import { useFilterField } from "@/components/kit/filter-context"
import {
  OptionList,
  OptionRow,
  OptionRows,
  useOptionItems,
  useOptionList,
} from "@/components/kit/option-list"
import { Tag } from "@/components/kit/tag"
import { num } from "@/lib/format"
import { TOUCH_FIELD } from "@/lib/touch-field"
import { cn } from "@/lib/utils"

export type SelectOption = {
  value: string
  label: React.ReactNode
  /** Facet count, shown muted at the end of the item; 0 disables the option. */
  count?: number
  /** Plain text for the trigger when the label is rich. */
  text?: string
  /** Draw a rule above this option (between facet options and named ones). */
  separator?: boolean
}

/** The tags of a form field: a hundred picks do not grow it, the list has them all. */
const MAX_TAGS = 6

function optionText(option: SelectOption): string {
  return (
    option.text ??
    (typeof option.label === "string" ? option.label : option.value)
  )
}

/**
 * Select over a fixed list, with facet counts: a filter in a `FilterField`,
 * or a form field, which shows its picks as tags, six and then "+N", and wraps. The list,
 * search box, rows and keyboard are the kit's one listbox (`option-list.tsx`).
 * - Multi-select (`multiple={true}`): left checkbox + subtle selected row tint
 *   + flush-right plain counts. Several picks mean "any of these" (OR); a
 *   precise query (all of, none of) is `QueryFilters`. The pill reads
 *   "canary +1".
 * - Single-select (`multiple={false}`): an "Any" row (the `placeholder`) first,
 *   flush-left labels and flush-right counts with a trailing check icon after
 *   the count when selected.
 * - Automatically shows a search input once options exceed `searchAt` (default 6).
 * - A count of 0 greys the option out (unless it is picked).
 * - No internal `Select all` / `Clear` dropdown footer: clearable filters use
 *   the `FilterField` pill's `×` button.
 * - Inside a `FilterField`, drops its own frame in the content-sized pill
 *   (as wide as its word or its value) and sizes its popover to its
 *   longest option: never narrower than the pill, 208px at least when it
 *   holds a search box, 352px at most. As a form field the list is 208px
 *   (at least its trigger) and never shrinks while open.
 */
export function MultiSelect({
  id,
  labelledBy,
  "aria-label": ariaLabel,
  describedBy,
  invalid,
  disabled = false,
  options,
  value,
  onChange,
  placeholder = "Any",
  multiple = true,
  searchAt = 6,
  noun = "options",
  icon,
  className,
}: {
  /** Past this many options, a search box filters the list (default 6). */
  searchAt?: number
  /** Plural noun for the search box ("projects"). */
  noun?: string
  /** Optional leading icon inside the trigger. */
  icon?: React.ReactNode
  id?: string
  labelledBy?: string
  "aria-label"?: string
  describedBy?: string
  invalid?: boolean
  disabled?: boolean
  options: SelectOption[]
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
  multiple?: boolean
  className?: string
}) {
  const field = useFilterField()
  const list = useOptionList({ holdWidth: true })
  const valueId = useId()

  const textByValue = useMemo(() => {
    const map = new Map<string, string>()
    for (const option of options) map.set(option.value, optionText(option))
    return map
  }, [options])
  const textOf = (v: string) => textByValue.get(v) ?? v

  const shown = useOptionItems(options, optionText, list.q)
  const showSearch = options.length > searchAt
  const showAny =
    !multiple && (!list.q || placeholder.toLowerCase().includes(list.q))
  const selectedSet = useMemo(() => new Set(value), [value])

  const pick = (v: string) => {
    if (multiple) {
      list.hold()
      onChange(
        selectedSet.has(v) ? value.filter((x) => x !== v) : [...value, v]
      )
    } else {
      onChange(v ? [v] : [])
      list.setOpen(false)
    }
  }

  const visibleSummary =
    value.length === 0
      ? ""
      : value.length === 1
        ? textOf(value[0])
        : `${textOf(value[0])} +${num(value.length - 1)}`
  const asTags = !field && multiple && value.length > 0
  // Never "+1": the one it hides takes no more room.
  const tagsShown = value.length > MAX_TAGS + 1 ? MAX_TAGS : value.length
  const standaloneValues =
    !field && value.length > 0 ? value.map(textOf).join(", ") : ""

  return (
    <>
      <OptionList
        list={list}
        field={field}
        disabled={disabled}
        id={id}
        labelledBy={labelledBy}
        aria-label={ariaLabel}
        describedBy={
          [standaloneValues ? valueId : null, describedBy]
            .filter(Boolean)
            .join(" ") || undefined
        }
        invalid={invalid}
        active={value.length > 0}
        summary={visibleSummary}
        triggerClassName={[
          "h-8 max-w-full",
          !field && TOUCH_FIELD,
          asTags &&
            "h-auto min-h-8 pr-2 pl-1.5 in-data-[slot=field]:max-sm:h-auto in-data-[slot=field]:max-sm:min-h-10 in-data-[slot=field]:pointer-coarse:h-auto in-data-[slot=field]:pointer-coarse:min-h-10",
          className,
        ]}
        icon={icon}
        iconLit={value.length > 0 || field?.active}
        formWidth="w-52 max-w-[min(24rem,calc(100vw-2rem))] min-w-(--anchor-width)"
        search={showSearch}
        noun={noun}
        multiselectable={multiple}
        count={shown.length + (showAny ? 1 : 0)}
        empty={shown.length === 0 && !showAny}
        rows={
          <>
            {showAny ? (
              <OptionRow
                quiet
                mark="tick"
                selected={value.length === 0}
                onSelect={() => pick("")}
                label={placeholder}
              />
            ) : null}
            <OptionRows
              items={shown}
              render={({ option, text }) => {
                const selected = selectedSet.has(option.value)
                return (
                  <OptionRow
                    key={option.value}
                    mark={multiple ? "box" : "tick"}
                    selected={selected}
                    disabled={option.count === 0 && !selected}
                    onSelect={() => pick(option.value)}
                    aria-label={
                      option.count !== undefined
                        ? `${text}, ${num(option.count)}`
                        : text
                    }
                    label={option.label}
                    hint={option.count}
                  />
                )
              }}
            />
          </>
        }
      >
        {field ? (
          <span className="flex min-w-0 flex-1 items-baseline gap-1 text-left">
            <span
              className={cn(
                "truncate",
                value.length > 0 && "font-medium text-foreground"
              )}
            >
              {value.length ? textOf(value[0]) : field.label}
            </span>
            {value.length > 1 ? (
              <span className="shrink-0 text-muted-foreground tabular-nums">
                +{num(value.length - 1)}
              </span>
            ) : null}
          </span>
        ) : value.length === 0 ? (
          <span className="min-w-0 truncate text-muted-foreground">
            {placeholder}
          </span>
        ) : asTags ? (
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">
            {value.slice(0, tagsShown).map((v) => (
              <Tag key={v} size="compact">
                {textOf(v)}
              </Tag>
            ))}
            {value.length > tagsShown ? (
              <Tag size="compact">{`+${num(value.length - tagsShown)}`}</Tag>
            ) : null}
          </span>
        ) : (
          <span className="min-w-0 truncate">{textOf(value[0])}</span>
        )}
      </OptionList>
      {standaloneValues ? (
        <span id={valueId} className="sr-only">
          {standaloneValues}
        </span>
      ) : null}
    </>
  )
}
