"use client"

import { useEffect, useId, useRef, useState } from "react"
import { GripVerticalIcon } from "lucide-react"
import { flushSync } from "react-dom"

import { Button } from "@/components/ui/button"
import { CARD_BLEED, CARD_INSET } from "@/components/ui/card"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { DURATION, EASE_OUT, slideFrom } from "@/lib/motion"
import { dropIndex, moveItem, rowOffset, type RowBox } from "@/lib/sort-drag"
import { cn } from "@/lib/utils"

/** How far the pointer goes before a press is a drag. */
const SLACK = 4
/** What a handle takes from its row: itself and the gap, less its bleed. */
const HANDLE_ROOM = 32
/** Within this of the view's edge the page scrolls along, faster the closer it gets. */
const EDGE = 56
const EDGE_SPEED = 14

type Drag = {
  pointer: number
  from: number
  to: number
  startY: number
  y: number
  boxes: RowBox[]
  rows: HTMLElement[]
  scroller: Element
  scrolled: number
  moving: boolean
  frame: number
  onKey: (event: KeyboardEvent) => void
}

/**
 * Rows whose order means something (the first that matches wins, what runs
 * first), put in order by dragging the handle before each. Rows may differ in
 * height and hold any controls: only the handle drags, so a finger anywhere else
 * scrolls the page. By keyboard the handle is a button: the arrows, Home and End
 * move its row, Escape puts it back.
 *
 *   <SortableList
 *     label="Rules" items={rules} itemKey={(r) => r.id} itemLabel={(r) => r.path}
 *     onReorder={setRules} last={<>everything else</>}
 *   >
 *     {(rule) => <Input value={rule.path} ... />}
 *   </SortableList>
 *
 * Put it in a `CardContent` (its rows run from edge to edge of the card). For a
 * list that is only sorted for looking at, a table's sort is the thing to use.
 */
export function SortableList<T>({
  label,
  items,
  itemKey,
  itemLabel,
  onReorder,
  children,
  last,
  disabled = false,
  className,
}: {
  /** Names the list for assistive tech. */
  label: string
  items: readonly T[]
  itemKey: (item: T) => string | number
  /** What the item is called in the handle's name and when it moves. */
  itemLabel: (item: T) => string
  onReorder: (items: T[]) => void
  /** The row beside its handle. */
  children: (item: T, index: number) => React.ReactNode
  /** A row that always comes last and has no handle. */
  last?: React.ReactNode
  disabled?: boolean
  className?: string
}) {
  const list = useRef<HTMLUListElement>(null)
  const drag = useRef<Drag | null>(null)
  /** Where the arrows found the row, for Escape. */
  const found = useRef<{ key: string | number; index: number } | null>(null)
  const refocusing = useRef(false)
  const helpId = useId()
  const [lifted, setLifted] = useState<string | number | null>(null)
  const [said, setSaid] = useState("")

  const rowsNow = () =>
    [...(list.current?.children ?? [])].slice(0, items.length) as HTMLElement[]

  /** Rows that stand off their place glide to it. */
  const glide = (row: HTMLElement | undefined, from: number) => {
    if (!row || !from || !row.animate || prefersStill()) return
    row.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], {
      duration: DURATION.base,
      easing: EASE_OUT,
    })
  }

  const focusHandle = (index: number) => {
    refocusing.current = true
    const handle =
      rowsNow()[index]?.querySelector<HTMLElement>("[data-sort-handle]")
    handle?.focus({ preventScroll: true })
    refocusing.current = false
  }

  const place = (from: number, to: number) => {
    const item = items[from]
    setSaid(`${itemLabel(item)}, ${to + 1} of ${items.length}`)
    onReorder(moveItem(items, from, to))
  }

  /** Ends the drag itself; what it moved is still where it was moved to. */
  const release = () => {
    const at = drag.current
    drag.current = null
    if (at) {
      cancelAnimationFrame(at.frame)
      window.removeEventListener("keydown", at.onKey, true)
    }
    return at
  }

  const end = (drop: boolean) => {
    const at = release()
    if (!at?.moving) return
    const row = at.rows[at.from]
    const to = drop ? at.to : at.from
    const stands = shiftOf(row) - rowOffset(at.boxes, at.from, to, at.from)
    const left = drop ? [] : at.rows.map(shiftOf)
    flushSync(() => {
      setLifted(null)
      if (to !== at.from) place(at.from, to)
    })
    for (const each of at.rows) {
      each.style.translate = ""
      each.style.transition = ""
    }
    // The others are where they belong after a drop, and go back after Escape.
    if (!drop)
      at.rows.forEach((each, i) => i !== at.from && glide(each, left[i]))
    glide(row, stands)
    focusHandle(to)
  }

  const latest = useRef({ end, release })
  useEffect(() => {
    latest.current = { end, release }
  })
  useEffect(() => () => void latest.current.release(), [])
  // Rows that came or went under a drag: the places it measured are gone.
  const keys = items.map(itemKey).join("\n")
  useEffect(() => latest.current.end(false), [keys])

  const follow = () => {
    const at = drag.current
    if (!at) return
    const { scroller } = at
    const view = viewOf(scroller)
    const over = at.y - (view.bottom - EDGE)
    const under = view.top + EDGE - at.y
    const push = Math.min(1, Math.max(over, under, 0) / EDGE)
    // Only while there is more of the list that way.
    const rest = list.current?.getBoundingClientRect()
    const more =
      rest && (over > 0 ? rest.bottom > view.bottom : rest.top < view.top)
    if (push > 0 && more)
      scroller.scrollTop += Math.ceil(push * EDGE_SPEED) * (over > 0 ? 1 : -1)

    const first = at.boxes[0].top - at.boxes[at.from].top
    const end = rowOffset(at.boxes, at.from, at.boxes.length - 1, at.from)
    const dy = at.y - at.startY + scroller.scrollTop - at.scrolled
    const held = Math.min(end, Math.max(first, dy))
    at.to = dropIndex(at.boxes, at.from, held)
    at.rows.forEach((row, i) => {
      const y = i === at.from ? held : rowOffset(at.boxes, at.from, at.to, i)
      row.style.translate = y ? `0 ${y}px` : ""
    })
    at.frame = requestAnimationFrame(follow)
  }

  const lift = (at: Drag) => {
    at.moving = true
    at.rows = rowsNow()
    at.boxes = at.rows.map((row) => ({
      top: row.offsetTop,
      height: row.offsetHeight,
    }))
    at.rows.forEach((row, i) => {
      if (i !== at.from)
        row.style.transition = `translate ${DURATION.base}ms ${EASE_OUT}`
    })
    setLifted(itemKey(items[at.from]))
    window.addEventListener("keydown", at.onKey, true)
    at.frame = requestAnimationFrame(follow)
  }

  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const { key } = event
    const kept = found.current
    const target =
      key === "ArrowUp"
        ? index - 1
        : key === "ArrowDown"
          ? index + 1
          : key === "Home"
            ? 0
            : key === "End"
              ? items.length - 1
              : key === "Escape" && kept?.key === itemKey(items[index])
                ? kept.index
                : null
    if (target === null || drag.current) return
    event.preventDefault()
    if (key === "Escape") {
      event.stopPropagation()
      found.current = null
    } else found.current = kept ?? { key: itemKey(items[index]), index }
    if (target < 0 || target >= items.length || target === index) return
    const rows = rowsNow()
    const tops = rows.map((row) => row.offsetTop)
    flushSync(() => place(index, target))
    const now = rowsNow()
    focusHandle(target)
    // Before it glides: a row on its way still counts as being where it was.
    now[target]?.scrollIntoView?.({ block: "nearest" })
    now.forEach((row) => {
      const before = rows.indexOf(row)
      if (before >= 0) glide(row, tops[before] - row.offsetTop)
    })
  }

  // One row has no order: no handle, and no room kept for one. While the list is
  // disabled the room stays, or every row would jump.
  const handles = items.length > 1
  const had = useRef(handles)
  // The room comes and goes with the second row: every row glides aside for it.
  useIsomorphicLayoutEffect(() => {
    if (had.current === handles) return
    had.current = handles
    const from = handles ? -HANDLE_ROOM : HANDLE_ROOM
    for (const row of list.current?.children ?? []) {
      slideFrom(row.lastElementChild, { marginLeft: `${from}px` })
      slideFrom(row.querySelector("[data-sort-handle]"), { opacity: 0 })
    }
  }, [handles])
  return (
    <div data-slot="sortable-list" className={cn(CARD_BLEED, className)}>
      <span id={helpId} hidden>
        Arrow keys move it, Escape puts it back.
      </span>
      <span aria-live="assertive" className="sr-only">
        {said}
      </span>
      <ul ref={list} aria-label={label} className="relative divide-y border-t">
        {items.map((item, index) => {
          const key = itemKey(item)
          return (
            <li
              key={key}
              data-slot="sortable-row"
              data-lifted={lifted === key || undefined}
              className={cn(
                // Clear of the top bar and of a form's bar at the foot.
                "group/sort flex scroll-mt-16 scroll-mb-20 items-start gap-2 py-3 last:rounded-b-xl",
                CARD_INSET,
                lifted === key && "relative z-10 bg-popover"
              )}
            >
              {lifted === key ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 border border-popup-line shadow-popup"
                />
              ) : null}
              {handles ? (
                <Button
                  variant="ghost"
                  size="icon"
                  data-sort-handle=""
                  aria-label={`Move ${itemLabel(item)}`}
                  aria-describedby={helpId}
                  className={cn(
                    "-ml-2 cursor-grab touch-none text-muted-foreground [-webkit-touch-callout:none]",
                    // As high as the field it stands before, which grows by touch.
                    "group-has-data-[slot=field]/sort:max-sm:h-10 group-has-data-[slot=field]/sort:pointer-coarse:h-10",
                    lifted === key && "cursor-grabbing",
                    disabled && "invisible"
                  )}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || !event.isPrimary || !list.current)
                      return
                    event.currentTarget.setPointerCapture?.(event.pointerId)
                    const scroller = scrollerOf(list.current)
                    drag.current = {
                      pointer: event.pointerId,
                      from: index,
                      to: index,
                      startY: event.clientY,
                      y: event.clientY,
                      boxes: [],
                      rows: [],
                      scroller,
                      scrolled: scroller.scrollTop,
                      moving: false,
                      frame: 0,
                      onKey: (key) => {
                        if (key.key !== "Escape") return
                        // It ends the drag, not the dialog around the list.
                        key.preventDefault()
                        key.stopPropagation()
                        latest.current.end(false)
                      },
                    }
                  }}
                  onPointerMove={(event) => {
                    const at = drag.current
                    if (at?.pointer !== event.pointerId) return
                    at.y = event.clientY
                    if (!at.moving && Math.abs(at.y - at.startY) > SLACK)
                      lift(at)
                  }}
                  onPointerUp={() => end(true)}
                  onPointerCancel={() => end(false)}
                  onLostPointerCapture={() => end(false)}
                  onKeyDown={(event) => onKeyDown(event, index)}
                  onBlur={() => {
                    if (!refocusing.current) found.current = null
                  }}
                >
                  <GripVerticalIcon aria-hidden />
                </Button>
              ) : null}
              <div className="min-w-0 flex-1">{children(item, index)}</div>
            </li>
          )
        })}
        {last ? (
          <li
            data-slot="sortable-last"
            className={cn("flex items-start gap-2 py-3", CARD_INSET)}
          >
            {handles ? <span className="-ml-2 size-8 shrink-0" /> : null}
            <div className="min-w-0 flex-1">{last}</div>
          </li>
        ) : null}
      </ul>
    </div>
  )
}

const prefersStill = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

/** Where a row stands right now, a glide under way included. */
const shiftOf = (row: HTMLElement) =>
  Number.parseFloat(getComputedStyle(row).translate?.split(" ")[1] ?? "0") || 0

/** What scrolls when the list is longer than the view. */
function scrollerOf(el: Element): Element {
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (up === document.body) break
    if (
      up.scrollHeight > up.clientHeight &&
      /auto|scroll/.test(getComputedStyle(up).overflowY)
    )
      return up
  }
  return document.scrollingElement ?? document.documentElement
}

function viewOf(scroller: Element) {
  if (scroller === document.scrollingElement)
    return { top: 0, bottom: window.innerHeight }
  const { top, bottom } = scroller.getBoundingClientRect()
  return { top: Math.max(0, top), bottom: Math.min(window.innerHeight, bottom) }
}
