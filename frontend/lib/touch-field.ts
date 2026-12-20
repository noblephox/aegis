/**
 * A form field's size under a finger (docs/DESIGN_GUIDELINES.md §7): editable
 * `<input>` and `<textarea>` controls scale to 40px (`h-10`) with 16px
 * (`text-base`) text on phones and coarse touch so iOS Safari never zooms the
 * page on focus, while form action buttons stay 14px (`text-sm`) inside 40px
 * touch hit boxes.
 *
 * `TOUCH_FIELD` / `TOUCH_SELECT` scope height scaling to `in-data-[slot=field]`
 * so toolbar and filter controls keep their own compact height; `TOUCH_INPUT_TEXT`
 * guarantees 16px text on every editable `<input>` and `<textarea>` even
 * outside `<Field>`. Desktop is untouched.
 */
export const TOUCH_INPUT_TEXT = "max-sm:text-base pointer-coarse:text-base"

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

/**
 * Right padding on clearable triggers/inputs so `TOUCH_CLEAR` (`size-7` +
 * `right-[5px]` = 33px) never crowds or overlaps text inside a `Field` on
 * phones / touch. Scoped identically to `TOUCH_CLEAR`.
 */
export const TOUCH_CLEAR_PADDING =
  "in-data-[slot=field]:max-sm:pr-10 in-data-[slot=field]:pointer-coarse:pr-10"
