"use client"

import { createContext, useContext } from "react"

/** True inside FilterBar's phone filter sheet. */
export const FilterSheetContext = createContext(false)

/** Bumped by FilterBar's bar-level Reset so a debounced SearchInput drops pending text. */
export const FilterResetContext = createContext(0)

/**
 * What a control inside a `FilterField` needs to draw itself as part of the
 * field's pill: the label it shows while unset (the value takes its place
 * once set), whether the field is set, and whether the field draws its own
 * clear button (the control then drops its chevron). `null` outside a
 * FilterField.
 *
 * Kept apart from filter-bar.tsx so a form's SelectField doesn't pull the
 * filter bar (and its drawer) into the bundle.
 */
export type FilterFieldState = {
  label: string
  active: boolean
  clearable: boolean
  onClear?: () => void
  /** Outer `[data-slot="filter-field"]` frame so popups anchor to the full pill (incl. clear button). */
  anchorRef?: React.RefObject<HTMLDivElement | null>
  /** Value-only segment (e.g. QueryFilters): omits the leading icon and trailing chevron. */
  valueOnly?: boolean
}
export const FilterFieldContext = createContext<FilterFieldState | null>(null)
export const useFilterField = () => useContext(FilterFieldContext)

/**
 * For a control's trigger inside a FilterField: no frame of its own (the
 * field draws the pill and the focus ring).
 */
export const FILTER_BARE =
  "h-full min-w-0 flex-1 rounded-[inherit] border-0 bg-transparent py-0 shadow-none ring-0 outline-none hover:bg-transparent! focus-visible:border-0 focus-visible:ring-0 aria-expanded:border-0 aria-expanded:bg-transparent!"

/**
 * The trigger's classes inside a FilterField, or "" outside one: bare,
 * content-sized within the pill (`min-w-[104px]`, growing to fit its value),
 * and without its chevron once the field's × takes that place (the × is as
 * wide as the chevron it replaces).
 */
export function filterTriggerClass(field: FilterFieldState | null) {
  if (!field) return ""
  return [
    FILTER_BARE,
    "w-auto max-w-full gap-1.5 text-sm",
    field.valueOnly
      ? "px-2.5 has-data-[icon=inline-start]:pl-2.5 has-data-[icon=inline-end]:pr-2.5 has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2.5"
      : field.active && field.clearable
        ? "pl-2.5 pr-[3px] has-data-[icon=inline-start]:pl-2.5 has-data-[icon=inline-end]:pr-[3px] has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-[3px] [&>svg:last-child]:hidden"
        : "pl-2.5 pr-2 has-data-[icon=inline-start]:pl-2.5 has-data-[icon=inline-end]:pr-2 has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2",
  ].join(" ")
}
