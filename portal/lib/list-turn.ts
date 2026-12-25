/**
 * A list is a table from 640px up and rows of its own on a phone
 * (`components/kit/table-core.tsx`). This says which, and keeps the reader's
 * place when it changes under them (a phone turned, a window dragged): the first
 * row in view stays the first, though the rows have another height, and so does
 * what stands between lists; the top of the page stays its top and the foot its
 * foot. Turning back returns to the same place, also where the other way was too
 * short for it. A page without a list is the browser's to keep.
 *
 * All lists change in one commit, and the page is put right before that frame is
 * painted. Where it stood is looked up once a scroll has rested: once the size
 * has changed, the browser may have cut the scroll already. A turn before that
 * rest goes by what is in view at the new size, which can be a few rows off.
 */

const WIDE = "(min-width: 640px)"
const LISTS = '[data-slot="list-table"], [data-slot="data-table"]'

/** What is at the upper edge of a scroller: a row by its number, for the other
 *  version of the list has its own, or any other element. */
type Mark = {
  el: Element
  row?: { list: Element; index: number }
  /** Where its top is to that edge: `share` of its height, and `px`. */
  share: number
  px: number
}

type Place = {
  y: number
  foot: boolean
  /** What floats at the foot (the bulk bar, a message) lengthens the page, so
   *  its foot is another. */
  bar: string
  /** Rows in all lists here. Another count: not the lists that were looked at. */
  count: number
  mark?: Mark
}

let query: MediaQueryList | null = null
/** What the lists are drawn as. A new size is there a moment earlier. */
let wide = false
/** The size is new and `turn` has not run yet. */
let turning = false
let firstLook = 0
const REST_MS = 100
/** Scrolled, and not looked at since. */
const moved = new Set<Element>()
let movedAt = 0
let resting = 0
const lists = new Set<() => void>()
const places = new WeakMap<Element, Place>()

const canAsk = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"

/** The rows of a list, of the one of its two versions that shows. */
const rowsOf = (list: Element) =>
  Array.from(list.querySelectorAll("tbody, ul[data-table-home]")).find(
    (rows) => rows.getClientRects().length > 0
  )?.children

function scrollerOf(el: Element) {
  for (let node = el.parentElement; node; node = node.parentElement)
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node
  return null
}

/** Asked anew: Safari's `query` answers for the old size until it says "change". */
const isWide = () => window.matchMedia(WIDE).matches

const edgeOf = (scroller: Element) =>
  scroller.getBoundingClientRect().top + scroller.clientTop

/** The first element in view, from the scroller down to a row or a piece of text. */
function markAt(scroller: Element, edge: number): Mark | undefined {
  const reaches = (el: Element) => {
    const { height, bottom } = el.getBoundingClientRect()
    return height > 1 && bottom > edge + 1
  }
  let el = scroller
  let row: Mark["row"]
  for (;;) {
    const list = el.matches(LISTS) ? el : null
    if (list) {
      const rows = rowsOf(list)
      if (!rows?.length) break
      // They stand in order: halve them. Past them all, at the foot of the
      // list, the last one tells the place.
      let index = 0
      for (let end = rows.length - 1; index < end;) {
        const half = (index + end) >> 1
        if (reaches(rows[half])) end = half
        else index = half + 1
      }
      el = rows[index]
      row = { list, index }
      break
    }
    const next = Array.from(el.children).find(reaches)
    if (!next) break
    el = next
    if (el.getBoundingClientRect().top >= edge) break
  }
  if (el === scroller) return
  const { top, height } = el.getBoundingClientRect()
  const share = Math.min(0, Math.max(-1, (top - edge) / height))
  return { el, row, share, px: top - edge - share * height }
}

function look(scroller: Element): Place {
  const y = scroller.scrollTop
  const { scrollHeight, clientHeight } = scroller
  return {
    y,
    foot: y > 1 && y >= scrollHeight - clientHeight - 1,
    bar: ["data-has-bulk-bar", "data-has-error-strip"]
      .filter((name) => scroller.hasAttribute(name))
      .join(),
    count: Array.from(scroller.querySelectorAll(LISTS)).reduce(
      (sum, list) => sum + (rowsOf(list)?.length ?? 0),
      0
    ),
    mark: y > 1 ? markAt(scroller, edgeOf(scroller)) : undefined,
  }
}

/** The element a mark means in the version that is drawn now. */
const markedBy = ({ el, row }: Mark) =>
  row ? rowsOf(row.list)?.[row.index] : el.isConnected ? el : undefined

const scrollers = () =>
  new Set(Array.from(document.querySelectorAll(LISTS), scrollerOf))

/** Runs on every scroll: only remembers that it moved. */
function onScroll({ target }: Event) {
  movedAt = performance.now()
  if (turning || !(target instanceof Element)) return
  moved.add(target)
  resting ||= window.setTimeout(rest, REST_MS)
}

/** Before the scroll events of that frame: what comes next is scrolled by the
 *  new size, with the lists still drawn for the old one. */
function onResize() {
  turning = isWide() !== wide
}

function rest() {
  const left = movedAt + REST_MS - performance.now()
  resting = left > 1 ? window.setTimeout(rest, left) : 0
  // The size has just changed: `turn` is next.
  if (resting || isWide() !== wide) return
  for (const scroller of moved) {
    // Put there by `turn`: the row it was put at is what counts.
    const { y = -9 } = places.get(scroller) ?? {}
    if (Math.abs(scroller.scrollTop - y) > 1 && scroller.querySelector(LISTS))
      places.set(scroller, look(scroller))
  }
  moved.clear()
}

/** The place a scroller had, unless it moved or its rows changed since: then as
 *  it stands now. */
function placeOf(scroller: Element) {
  const now = look(scroller)
  // The new size may have cut the scroll: its foot is not the reader's.
  if (moved.delete(scroller)) return { ...now, foot: false }
  const place = places.get(scroller)
  if (place?.count !== now.count) return now
  if (place.mark && markedBy(place.mark) !== place.mark.el) return now
  return { ...place, foot: place.foot && place.bar === now.bar }
}

function turn() {
  const before = new Map<Element, Place>()
  for (const scroller of scrollers())
    if (scroller) before.set(scroller, placeOf(scroller))
  wide = isWide()
  turning = false
  for (const draw of lists) draw()
  // React has drawn them by then, and nothing is painted yet.
  requestAnimationFrame(() => {
    for (const [scroller, place] of before) {
      const { foot, mark } = place
      const el = mark && markedBy(mark)
      if (foot) scroller.scrollTop = scroller.scrollHeight
      else if (el?.getClientRects().length) {
        const { top, height } = el.getBoundingClientRect()
        scroller.scrollTop +=
          top - edgeOf(scroller) - mark!.share * height - mark!.px
      }
      const { y, bar, count } = look(scroller)
      places.set(scroller, {
        y,
        foot,
        bar,
        count,
        mark: mark && el && { ...mark, el },
      })
    }
  })
}

/** Where a row stood, for a way back that finds the list drawn the other way. */
export type RowPlace = {
  /** Which list of the page, which row of it, and whether it was a table's. */
  list: number
  index: number
  table: boolean
  /** Its top to the upper edge of the page area; above it, a share of its height. */
  px: number
  share: number
}

/** The place of the row that holds `link`, else of the first one in view. */
export function rowPlaceOf(
  scroller: Element,
  link?: Element
): RowPlace | undefined {
  const edge = edgeOf(scroller)
  const mark = link ? undefined : markAt(scroller, edge)?.row
  const list = link ? link.closest(LISTS) : mark?.list
  const rows = list && rowsOf(list)
  if (!rows) return
  const index = link
    ? Array.from(rows).findIndex((row) => row.contains(link))
    : mark!.index
  if (index < 0) return
  const row = rows[index]
  const { top, height } = row.getBoundingClientRect()
  return {
    list: Array.from(scroller.querySelectorAll(LISTS)).indexOf(list),
    index,
    table: row.localName === "tr",
    px: Math.max(0, top - edge),
    share: Math.min(0, (top - edge) / height),
  }
}

/** The scroll that puts the row back there, all of it in view, now that its list
 *  is drawn the other way. Null when it is drawn as it was: the pixel is right. */
export function scrollToRow(scroller: Element, place: RowPlace) {
  const list = scroller.querySelectorAll(LISTS)[place.list]
  const row = list && rowsOf(list)?.[place.index]
  if (!row || (row.localName === "tr") === place.table) return null
  const { top, height } = row.getBoundingClientRect()
  const lowest = Math.max(0, scroller.clientHeight - height)
  const at = Math.min(place.px, lowest) + place.share * height
  const most = scroller.scrollHeight - scroller.clientHeight
  const y = scroller.scrollTop + top - edgeOf(scroller) - at
  return Math.round(Math.min(most, Math.max(0, y)))
}

export function subscribeListTurn(draw: () => void) {
  if (!canAsk()) return () => {}
  lists.add(draw)
  if (!query) {
    query = window.matchMedia(WIDE)
    wide = isWide()
    query.addEventListener("change", turn)
    window.addEventListener("resize", onResize)
    // Captured: scroll events don't bubble, and a dialog scrolls by itself.
    document.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    })
    // Scrolled before the page was alive.
    firstLook = requestAnimationFrame(() => {
      for (const scroller of scrollers())
        if (scroller && !places.has(scroller))
          places.set(scroller, look(scroller))
    })
  }
  return () => {
    lists.delete(draw)
    if (lists.size) return
    cancelAnimationFrame(firstLook)
    window.clearTimeout(resting)
    resting = 0
    turning = false
    moved.clear()
    query?.removeEventListener("change", turn)
    window.removeEventListener("resize", onResize)
    document.removeEventListener("scroll", onScroll, { capture: true })
    query = null
  }
}

/** Whether lists are tables now (also where nothing can be asked). Not before
 *  `turn` says so: a list drawn anew meanwhile would change on its own. */
export const isListWide = () => !canAsk() || (query ? wide : isWide())
