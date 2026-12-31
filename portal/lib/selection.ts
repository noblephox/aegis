/**
 * Row selection, as pure set operations over row ids
 * (docs/DESIGN_GUIDELINES.md §6). `useRowSelection` wraps these in state; DataTable and ListTable
 * draw the checkboxes.
 *
 * The rules:
 * - Keyed by row id (the resource name), never by index: a poll that hands
 *   in a new array, a re-sort or a page change keeps the selection.
 * - Shift-click selects the range between the last row clicked (the anchor)
 *   and this one, in the order on screen, and gives the whole range the
 *   clicked row's new state. Without an anchor on screen it is a plain click.
 * - There is no header checkbox. The bulk bar's chip selects the page
 *   ("Select this page": adds it, or narrows to it when it is all in) and,
 *   when the table can name every row the filter matches, "Select all N".
 * - A bulk action leaves the selection as it is, so a second action needs no
 *   re-selecting; the operator ends it with Done or Clear.
 * - A new filter or search clears the selection (`resetKey`): a bulk action
 *   must not reach rows the reader can no longer see.
 * - Rows that disappear (deleted, polled away) drop out when the table knows
 *   every row id (`rowIds`); a server-paged table can't know, so ids from
 *   other pages stay selected until cleared.
 */

import { num } from "@/lib/format"

export type SelectionSet = ReadonlySet<string>

export function toggleOne(
  selected: SelectionSet,
  id: string,
  checked: boolean
): Set<string> {
  const next = new Set(selected)
  if (checked) next.add(id)
  else next.delete(id)
  return next
}

/**
 * The anchor-to-`id` range in `order`, inclusive, set to `checked`. Falls
 * back to a single toggle when the anchor isn't in `order`.
 */
export function toggleRange(
  selected: SelectionSet,
  order: readonly string[],
  anchor: string | null,
  id: string,
  checked: boolean
): Set<string> {
  const to = order.indexOf(id)
  const from = anchor === null ? -1 : order.indexOf(anchor)
  if (to < 0 || from < 0) return toggleOne(selected, id, checked)
  const next = new Set(selected)
  const [lo, hi] = from < to ? [from, to] : [to, from]
  for (let i = lo; i <= hi; i++) {
    if (checked) next.add(order[i])
    else next.delete(order[i])
  }
  return next
}

export type PageState = "none" | "some" | "all"

/** How much of `pageIds` is selected. */
export function pageState(
  selected: SelectionSet,
  pageIds: readonly string[]
): PageState {
  if (pageIds.length === 0) return "none"
  let count = 0
  for (const id of pageIds) if (selected.has(id)) count++
  return count === 0 ? "none" : count === pageIds.length ? "all" : "some"
}

/**
 * "Select this page": adds the page to the selection. When the page is all
 * in already it narrows the selection to the page instead, which is the way
 * back from a "Select all" that went too far.
 */
export function selectPage(
  selected: SelectionSet,
  pageIds: readonly string[]
): Set<string> {
  if (pageState(selected, pageIds) === "all") return new Set(pageIds)
  const next = new Set(selected)
  for (const id of pageIds) next.add(id)
  return next
}

/** The selection is exactly the page shown: "Select this page" has nothing to do. */
export function isOnlyPage(
  selected: SelectionSet,
  pageIds: readonly string[]
): boolean {
  return (
    pageIds.length > 0 &&
    selected.size === pageIds.length &&
    pageState(selected, pageIds) === "all"
  )
}

/** The selected ids that still exist, in `rowIds` order. */
export function prune(
  selected: SelectionSet,
  rowIds: readonly string[]
): string[] {
  return rowIds.filter((id) => selected.has(id))
}

/** More rows than this and any bulk action confirms first (`bulkNeedsConfirm`). */
export const BULK_TYPE_THRESHOLD = 10

/**
 * The selected ids that are not among `pageIds` (the rows on screen), in
 * selection order. A server-paged table keeps a selection across pages, so
 * a bulk action can reach rows the operator no longer sees: BulkBar counts
 * them, and so does the bulk confirm (`confirmNames`, `offPageNote`).
 */
export function offPage(
  ids: readonly string[],
  pageIds: readonly string[]
): string[] {
  const shown = new Set(pageIds)
  return ids.filter((id) => !shown.has(id))
}

/** "1 on another page" / "3 on other pages"; "" when none. */
export function offPageCount(count: number): string {
  if (count <= 0) return ""
  return count === 1 ? "1 on another page" : `${num(count)} on other pages`
}

/** The first `max` names, then "and N more". */
export function nameList(names: readonly string[], max: number): string {
  const named = names.slice(0, max).join(", ")
  return names.length > max
    ? `${named} and ${num(names.length - max)} more`
    : named
}

/**
 * What a bulk delete's confirm says goes, inside its sentence: "cache-warmer,
 * sku-indexer and 10 more (12 on other pages)". Takes the names as the list
 * shows them, not ids, and how many of them are not on screen.
 */
export function confirmNames(
  names: readonly string[],
  offPage = 0,
  max = 10
): string {
  const named = nameList(names, max)
  if (offPage <= 0) return named
  return `${named} (${names.length === 1 ? "on another page" : offPageCount(offPage)})`
}

/**
 * For a confirm that names nothing else, its line about rows not on screen:
 * "2 of them are on other pages: cache-warmer, tag-classifier." Takes their
 * names as the list shows them, not ids. Up to `max`, then "and N more". ""
 * when none.
 */
export function offPageNote(off: readonly string[], max = 10): string {
  if (!off.length) return ""
  const named = nameList(off, max)
  return off.length === 1
    ? `1 of them is on another page: ${named}.`
    : `${num(off.length)} of them are on other pages: ${named}.`
}

/** What DataTable / ListTable pass `bulkActions` after the ids. */
export type BulkContext = {
  /** The selected ids not on the page shown (`offPage`). */
  offPage: readonly string[]
}

/**
 * Should a bulk action that isn't destructive (archive, pause) still confirm?
 * Yes when it reaches rows that are not on screen, or more than `threshold`
 * rows: the operator should see the names before it runs.
 */
export function bulkNeedsConfirm(
  count: number,
  offPage: number,
  threshold = BULK_TYPE_THRESHOLD
): boolean {
  return offPage > 0 || count > threshold
}

/**
 * A bulk toast's names (docs/DESIGN_GUIDELINES.md §8):
 * "item-01, item-02, item-03 +7". The first `max`, then how many more.
 */
export function namesSummary(ids: readonly string[], max = 3): string {
  const named = ids.slice(0, max).join(", ")
  return ids.length > max ? `${named} +${num(ids.length - max)}` : named
}
