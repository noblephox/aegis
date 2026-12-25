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
 * field draws the pill and the focus ring), and no colour or fade of its own:
 * the pill fades, what is in it inherits. Two fades in one another run one
 * behind the other, and the text blinks at the pill's edge. As high as the
 * pill's inside: a Button's own 40px on touch would hang over its lower edge.
 */
export const FILTER_BARE =
  "h-full min-w-0 flex-1 rounded-[inherit] pointer-coarse:min-h-0 border-0 bg-transparent py-0 text-inherit shadow-none not-disabled:not-aria-disabled:hover:text-inherit aria-expanded:text-inherit not-disabled:not-aria-disabled:not-data-disclosure-toggle:aria-expanded:text-inherit ring-0 transition-none outline-none hover:bg-transparent! focus-visible:border-0 focus-visible:ring-0 aria-expanded:border-0 aria-expanded:bg-transparent!"

/**
 * The trigger's classes inside a FilterField, or "" outside one: bare,
 * content-sized within the pill (as wide as its word or its value),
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
