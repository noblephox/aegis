"use client"

import { createContext, useEffect, useRef, useState } from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { TableCell, TableHead } from "@/components/ui/table"
import type { RowSelection } from "@/hooks/use-row-selection"
import { cn } from "@/lib/utils"

/**
 * Set by DataTable and ListTable around a row of a selectable table: enters
 * Select Mode with that row ticked. RowMenu draws it as its "Select" item, so
 * every row menu has one and no screen writes it.
 */
export const RowSelectContext = createContext<(() => void) | null>(null)

/**
 * The selection checkboxes DataTable and ListTable draw when given
 * `selection` (docs/DESIGN_GUIDELINES.md §7 Tables). Use them directly only in a
 * hand-built table.
 *
 * A row checkbox sits on a hit layer that covers its cell above the row's
 * RowLink (`data-select-hit`, kit.css), so a click near the box never opens
 * the row, and its click doesn't bubble to anything the row listens on. Its
 * own hit area is the ui Checkbox's 40×32 `after:` box, 44×44 on touch
 * screens. Shift+click (or Shift+Space) selects the range from the last row
 * clicked. ↑/↓ move to the checkbox of the row above / below.
 */
export function SelectRowCheckbox({
  selection,
  id,
  order,
  label,
}: {
  selection: RowSelection
  id: string
  /** The ids on screen, top to bottom: what a Shift range runs over. */
  order: readonly string[]
  /** "Select invoice 2041". */
  label: string
}) {
  // Pointer-down and key-down come before the toggle, so Shift is known
  // whichever event Base UI reports the change with.
  const shift = useRef(false)
  return (
    <Checkbox
      aria-label={label}
      checked={selection.isSelected(id)}
      onPointerDown={(event) => {
        shift.current = event.shiftKey
      }}
      // A Shift+click's default mousedown starts a text selection from the
      // last click to this row, highlighting the cells in between. Cancel it
      // and keep the focus the default would have given the box.
      onMouseDown={(event) => {
        if (!event.shiftKey) return
        event.preventDefault()
        event.currentTarget.focus()
      }}
      data-row-select=""
      className="pointer-coarse:after:-inset-x-3.5 pointer-coarse:after:-inset-y-3.5"
      onKeyDown={(event) => {
        shift.current = event.shiftKey
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        const next = siblingCheckbox(
          event.currentTarget,
          event.key === "ArrowDown" ? 1 : -1
        )
        if (!next) return
        event.preventDefault()
        // Don't let the row's own ↑/↓ (RowLink) move as well.
        event.stopPropagation()
        next.focus()
      }}
      onClick={(event) => event.stopPropagation()}
      onCheckedChange={(checked) => {
        selection.toggle(id, checked, { range: shift.current, order })
        shift.current = false
      }}
    />
  )
}

/** The row checkbox in the row `step` rows away (table row or phone item). */
function siblingCheckbox(from: HTMLElement, step: 1 | -1): HTMLElement | null {
  let row = from.closest("tr, li")
  while (row) {
    row = step === 1 ? row.nextElementSibling : row.previousElementSibling
    const box = row?.querySelector<HTMLElement>("[data-row-select]")
    if (box) return box
  }
  return null
}

/** The BulkBar's own 150ms: the column comes and goes with it. */
const SLIDE_MS = 150
/**
 * Small grace window past `SLIDE_MS` so CSS animations that begin on the next
 * paint frame always reach 100% (`0px` / `1rem`) before React unmounts the
 * select column.
 */
const SLIDE_SETTLE_MS = SLIDE_MS + 32

/**
 * The selection column's comings and goings: it stays mounted for its way
 * out. `slide` goes on the table as `data-select-slide`; the animation, of
 * `--select-col` (the column's width, which every column's width subtracts),
 * is in app/kit.css. `"out"`: the column is on its way out, so its cells are
 * inert.
 */
export function useSelectSlide(
  show: boolean,
  /** Off for a column that is always there. */
  animated: boolean
): { mounted: boolean; slide: "in" | "out" | undefined } {
  const [mounted, setMounted] = useState(show)
  const [prevShow, setPrevShow] = useState(show)
  const [entering, setEntering] = useState(show && animated)
  if (show !== prevShow) {
    setPrevShow(show)
    if (show) {
      if (!mounted) setMounted(true)
      if (animated) setEntering(true)
    } else if (entering) {
      setEntering(false)
    }
  }
  useEffect(() => {
    if (!show || !entering) return
    const still =
      !animated ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const timer = window.setTimeout(
      () => setEntering(false),
      still ? 0 : SLIDE_SETTLE_MS
    )
    return () => window.clearTimeout(timer)
  }, [show, entering, animated])
  useEffect(() => {
    if (show || !mounted) return
    const still =
      !animated ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const timer = window.setTimeout(
      () => setMounted(false),
      still ? 0 : SLIDE_SETTLE_MS
    )
    return () => window.clearTimeout(timer)
  }, [show, mounted, animated])
  return {
    mounted: show || (mounted && animated),
    slide: !animated
      ? undefined
      : show
        ? entering
          ? "in"
          : undefined
        : mounted
          ? "out"
          : undefined,
  }
}

/**
 * The `<th>` of the selection column. Empty: selecting a whole page (or
 * every row) is in the bulk bar's chip, so the head carries no checkbox.
 */
export function SelectHead({ className }: { className?: string }) {
  return (
    <TableHead
      data-cell="select"
      className={cn(
        "w-(--select-col) p-0 first:pl-0 [&+th]:pl-(--select-next-pl)",
        className
      )}
    >
      <span className="sr-only">Select</span>
    </TableHead>
  )
}

/** The `<td>` of the selection column. */
export function SelectCell({
  leaving = false,
  ...props
}: {
  selection: RowSelection
  id: string
  order: readonly string[]
  label: string
  /** On its way out (`useSelectSlide`): seen, not used. */
  leaving?: boolean
}) {
  return (
    <TableCell
      data-cell="select"
      inert={leaving || undefined}
      aria-hidden={leaving || undefined}
      className="p-0 first:pl-0 [&+td]:pl-(--select-next-pl)"
    >
      <span data-select-hit="">
        <SelectRowCheckbox {...props} />
      </span>
    </TableCell>
  )
}
