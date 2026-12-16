"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  isOnlyPage,
  prune,
  selectPage,
  toggleOne,
  toggleRange,
} from "@/lib/selection"

export type RowSelection = {
  /** Selected ids (pruned to `rowIds` when given). */
  ids: readonly string[]
  count: number
  isSelected: (id: string) => boolean
  /**
   * One row's checkbox. `range` (Shift held) selects from the last clicked
   * row to this one, in `order` (the ids on screen, top to bottom).
   */
  toggle: (
    id: string,
    checked: boolean,
    options?: { range?: boolean; order?: readonly string[] }
  ) => void
  /**
   * The bulk bar's "Select this page": adds the rows on screen, or narrows
   * the selection to them when they are all in already.
   */
  selectPage: (pageIds: readonly string[]) => void
  /** The selection is exactly the rows on screen. */
  isOnlyPage: (pageIds: readonly string[]) => boolean
  /** Replace the selection ("Select all N"; after a bulk action, keep failures). */
  set: (ids: readonly string[]) => void
  clear: () => void
  /**
   * The last change was a `resetKey` change that dropped a non-empty
   * selection (a filter or search changed). BulkBar says so politely:
   * "Selection cleared: filter changed". False again after any other change.
   */
  clearedByReset?: boolean
  /**
   * Monotonic token incremented whenever `resetKey` changes or the selection
   * is mutated (`toggle`, `selectPage`, `set`, `clear`). Used by `TableCore`
   * to discard stale in-flight async `selectAll.ids()` responses.
   */
  version?: number
}

/**
 * Selection state for DataTable / ListTable (rules in `lib/selection.ts`).
 * The page owns it, so the bulk bar's actions can read it:
 *
 *   const selection = useRowSelection({ resetKey: `${query}|${state}`, rowIds })
 *   <DataTable selection={selection} bulkActions={(ids) => ...} ... />
 *
 * - `resetKey`: anything the filter is made of; a change clears.
 * - `rowIds`: every row id the table has (client tables). Selected ids not in
 *   it are dropped from `ids` and `count` (a row polled away). Leave it out
 *   for server-paged tables, whose other pages are unknown.
 */
export function useRowSelection({
  resetKey = "",
  rowIds,
}: { resetKey?: string; rowIds?: readonly string[] } = {}): RowSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY)
  const [version, setVersion] = useState(0)
  const anchor = useRef<string | null>(null)

  // A new filter clears the selection (adjusting state during render).
  const [keySeen, setKeySeen] = useState(resetKey)
  const [clearedByReset, setClearedByReset] = useState(false)
  if (keySeen !== resetKey) {
    setKeySeen(resetKey)
    setClearedByReset(selected.size > 0)
    setSelected(EMPTY)
    setVersion((v) => v + 1)
  } else if (rowIds && selected.size > 0) {
    // Drop rows that left the list without a filter change (mutated, deleted,
    // polled away) so a later filter change does not announce clearing 0 rows.
    const pruned = new Set(prune(selected, rowIds))
    if (pruned.size !== selected.size) {
      setSelected(pruned.size > 0 ? pruned : EMPTY)
    }
  }

  // Drop the Shift-click anchor whenever the filter resets.
  useEffect(() => {
    anchor.current = null
  }, [resetKey])

  const ids = useMemo(
    () => (rowIds ? prune(selected, rowIds) : [...selected]),
    [selected, rowIds]
  )
  const live = useMemo(() => new Set(ids), [ids])

  const isSelected = useCallback((id: string) => live.has(id), [live])

  const toggle = useCallback<RowSelection["toggle"]>((id, checked, options) => {
    // Read the anchor now: the updater runs later, after it has moved.
    const from = anchor.current
    const order = options?.range ? options.order : undefined
    setClearedByReset(false)
    setVersion((v) => v + 1)
    setSelected((current) =>
      order
        ? toggleRange(current, order, from, id, checked)
        : toggleOne(current, id, checked)
    )
    anchor.current = id
  }, [])

  const getIsOnlyPage = useCallback(
    (pageIds: readonly string[]) => isOnlyPage(live, pageIds),
    [live]
  )

  const handleSelectPage = useCallback((pageIds: readonly string[]) => {
    setClearedByReset(false)
    setVersion((v) => v + 1)
    setSelected((current) => selectPage(current, pageIds))
  }, [])

  const set = useCallback((next: readonly string[]) => {
    setClearedByReset(false)
    setVersion((v) => v + 1)
    setSelected(new Set(next))
  }, [])

  const clear = useCallback(() => {
    anchor.current = null
    setClearedByReset(false)
    setVersion((v) => v + 1)
    setSelected(EMPTY)
  }, [])

  return useMemo(
    () => ({
      ids,
      count: ids.length,
      isSelected,
      toggle,
      selectPage: handleSelectPage,
      isOnlyPage: getIsOnlyPage,
      set,
      clear,
      clearedByReset,
      version,
    }),
    [
      ids,
      isSelected,
      toggle,
      handleSelectPage,
      getIsOnlyPage,
      set,
      clear,
      clearedByReset,
      version,
    ]
  )
}

const EMPTY: ReadonlySet<string> = new Set()
