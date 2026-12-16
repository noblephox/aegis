/**
 * A form field's size under a finger (docs/DESIGN_GUIDELINES.md §7): 40px tall
 * with 16px text on touch screens and phones, like the buttons of a form. Text
 * under 16px also makes iOS zoom the page on focus.
 *
 * Only inside a `Field`: the same controls are filters and table controls
 * too, and those have their own size. Desktop is untouched.
 */
export const TOUCH_FIELD =
  "in-data-[slot=field]:max-sm:h-10 in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:h-10 in-data-[slot=field]:pointer-coarse:text-base"

/**
 * The same for a select's trigger, whose own height hangs on `data-size`
 * (`sm` keeps its size: it sits in a dense row).
 */
export const TOUCH_SELECT =
  "in-data-[slot=field]:data-[size=default]:max-sm:h-10 in-data-[slot=field]:data-[size=default]:max-sm:text-base in-data-[slot=field]:data-[size=default]:pointer-coarse:h-10 in-data-[slot=field]:data-[size=default]:pointer-coarse:text-base"

/** The same for a date field's ×: centred in the taller field's end. */
export const TOUCH_CLEAR =
  "in-data-[slot=field]:max-sm:right-[5px] in-data-[slot=field]:max-sm:size-7 in-data-[slot=field]:pointer-coarse:right-[5px] in-data-[slot=field]:pointer-coarse:size-7"
