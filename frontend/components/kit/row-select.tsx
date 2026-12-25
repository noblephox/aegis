"use client"

import { Component, createContext, useEffect, useRef, useState } from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { TableCell, TableHead } from "@/components/ui/table"
import type { RowSelection } from "@/hooks/use-row-selection"
import { afterMotion, DURATION, EASE_DRAWER } from "@/lib/motion"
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

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

/**
 * The selection column stays mounted while it leaves (`leaving`: seen, not
 * used, and without any room of its own). `SelectGlide` moves it.
 */
export function useSelectColumn(
  show: boolean,
  /** Off for a column that is always there. */
  animated: boolean
): { mounted: boolean; leaving: boolean } {
  const [prevShow, setPrevShow] = useState(show)
  const [leaving, setLeaving] = useState(false)
  if (show !== prevShow) {
    setPrevShow(show)
    setLeaving(!show && animated && !reducedMotion())
  }
  // Counted as the BulkBar's exit is, so both go in one restyle of the page.
  useEffect(
    () =>
      leaving ? afterMotion(DURATION.fold, () => setLeaving(false)) : undefined,
    [leaving]
  )
  return { mounted: show || leaving, leaving }
}

/** What holds a row's content: a table's cells, or all of a phone row. */
const HOLDERS = "[data-col-id], [data-select-beside]"
const BOXES = "[data-select-hit], [data-select-box]"

/** The rows on screen, the head's too: what is out of view needs no motion. */
const rowsInView = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("tr, [data-table-home] > li")].filter(
    (row) => {
      const { top, bottom, height } = row.getBoundingClientRect()
      return height > 0 && bottom > 0 && top < window.innerHeight
    }
  )

type Drawn = { rects: Map<Element, DOMRect>; opacity: string }
type Move = { el: Element; by: number; frames: Keyframe[] }

/**
 * How the content of `el` gets from where it was drawn to where it is now.
 * What kept its width moves whole. What is narrower or wider now is taken
 * apart, so a badge at the end of a phone row stands still while the name
 * moves; text that is cut glides as it is cut now, under its cell's end.
 * What was not there before, or not seen, moves with what stands before it (`near`).
 */
function movesOf(
  el: Element,
  rects: Drawn["rects"],
  moves: Move[],
  near: number
): number {
  if (el.matches("[data-row-link]")) return near
  const now = el.getBoundingClientRect()
  let was = rects.get(el)
  // A tag that had no room stood out of sight on a line of its own.
  if (was && Math.abs(was.top - now.top) > now.height / 2) was = undefined
  const style = getComputedStyle(el)
  const resized = was !== undefined && Math.abs(was.width - now.width) > 0.5
  const cuts = style.overflowX !== "visible"
  const holdsText = [...el.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
  )
  if (
    style.display === "contents" ||
    (resized && !cuts && !holdsText && el.children.length > 0)
  ) {
    for (const child of el.children) near = movesOf(child, rects, moves, near)
    return near
  }
  if (!now.width) return near
  const end = /right|end/.test(style.textAlign)
  const by = !was ? near : end ? was.right - now.right : was.left - now.left
  if (Math.abs(by) < 0.1) return by
  // `translate` does nothing to a plain inline element.
  const at = (x: number): Keyframe =>
    style.display === "inline"
      ? { position: "relative", left: `${x}px` }
      : { translate: `${x}px` }
  const frames = [at(by), at(0)]
  if (resized && cuts && by > 0) {
    frames[0].clipPath = `inset(-1rem ${by}px -1rem -1rem)`
    frames[1].clipPath = "inset(-1rem 0px -1rem -1rem)"
  }
  moves.push({ el, by, frames })
  return by
}

/**
 * Moves a table in and out of Select Mode. The new layout is there at once,
 * so no text is cut or wrapped anew on the way: what is in the rows glides
 * from where it was drawn to where it is now, and the checkbox with its row,
 * by transform. Turned round half way, it starts from where it is.
 *
 * A class for `getSnapshotBeforeUpdate`: the one place that sees the page
 * before React changes it. The new places are read in a ResizeObserver, after
 * the browser's own layout and before its paint. Neither forces a layout.
 */
export class SelectGlide extends Component<{
  root: React.RefObject<HTMLElement | null>
  on: boolean
}> {
  private moving: Animation[] = []
  private watch: ResizeObserver | undefined

  getSnapshotBeforeUpdate(prev: { on: boolean }): Drawn | null {
    const root = this.props.root.current
    if (prev.on === this.props.on || !root) return null
    if (reducedMotion() || typeof ResizeObserver === "undefined") return null
    const box = root.querySelector(BOXES)
    const rects: Drawn["rects"] = new Map()
    for (const row of rowsInView(root))
      for (const el of row.querySelectorAll("*:not(svg *)"))
        rects.set(el, el.getBoundingClientRect())
    return { rects, opacity: box ? getComputedStyle(box).opacity : "0" }
  }

  componentDidUpdate(_props: unknown, _state: unknown, before: Drawn | null) {
    const root = this.props.root.current
    if (!before || !root) return
    this.watch?.disconnect()
    this.watch = new ResizeObserver(() => {
      this.watch?.disconnect()
      this.glide(root, before)
    })
    this.watch.observe(root)
  }

  componentWillUnmount() {
    this.watch?.disconnect()
  }

  private glide(root: HTMLElement, { rects, opacity }: Drawn) {
    const { on } = this.props
    for (const animation of this.moving) animation.cancel()
    const moves: Move[] = []
    for (const row of rowsInView(root)) {
      const start = moves.length
      for (const holder of row.querySelectorAll(HOLDERS)) {
        const before = moves.length
        let near = 0
        for (const child of holder.children)
          near = movesOf(child, rects, moves, near)
        // A cell that cuts its text would cut what glides in over its edge.
        if (moves.length > before)
          moves.push({
            el: holder,
            by: 0,
            frames: [{ overflow: "visible" }, { overflow: "visible" }],
          })
      }
      const box = row.querySelector<HTMLElement>(BOXES)
      if (!box) continue
      const by = moves[start]?.by ?? 0
      const rest = on ? 0 : -box.offsetWidth
      moves.push({
        el: box,
        by,
        frames: [
          { translate: `${by + rest}px`, opacity },
          { translate: `${rest}px`, opacity: on ? 1 : 0 },
        ],
      })
    }
    const moving = moves.map(({ el, frames }) => {
      const animation = el.animate(frames, {
        duration: DURATION.fold,
        easing: EASE_DRAWER,
        // A leaving checkbox stays gone until it is unmounted.
        fill: !on && el.matches(BOXES) ? "forwards" : "none",
      })
      animation.pause()
      return animation
    })
    this.moving = moving
    // Held at the start until this frame is painted: Firefox counts the time
    // that takes as part of the way, and the rows would leap.
    requestAnimationFrame(() => {
      for (const animation of moving)
        if (animation.playState === "paused") animation.play()
    })
  }

  render() {
    return null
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
        "w-(--select-col) p-0 first:pl-0 [&+th]:pl-(--surface-pad)",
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
  /** On its way out (`useSelectColumn`): seen, not used. */
  leaving?: boolean
}) {
  return (
    <TableCell
      data-cell="select"
      inert={leaving || undefined}
      aria-hidden={leaving || undefined}
      className="p-0 first:pl-0 [&+td]:pl-(--surface-pad)"
    >
      <span data-select-hit="">
        <SelectRowCheckbox {...props} />
      </span>
    </TableCell>
  )
}
