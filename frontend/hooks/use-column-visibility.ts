"use client"

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react"

import { useInitialColumnPrefs } from "@/components/kit/table-prefs-provider"
import {
  backfillColumnPrefs,
  effectiveHidden,
  parseHidden,
  readColumnPrefs,
  readColumnPrefsWithFallback,
  subscribeColumnPrefs,
  syncColumnPrefsCookie,
  writeColumnPrefs,
} from "@/lib/column-prefs"

export type ColumnOption = {
  id: string
  /** What the Columns menu calls it ("Region"). */
  label: string
  /** false: always shown, listed checked and disabled (the name column). */
  hideable?: boolean
}

export type ColumnVisibility = {
  /** The column ids hidden right now. */
  hidden: ReadonlySet<string>
  isVisible: (id: string) => boolean
  setVisible: (id: string, visible: boolean) => void
  /** Forget the stored choice: back to `defaultHidden`. */
  reset: () => void
  /** A choice is stored (the menu offers "Reset"). */
  customised: boolean
  columns: readonly ColumnOption[]
}

export function useColumnVisibility(
  /** null: no persistence and no menu; every column shows. */
  tableKey: string | null,
  columns: readonly ColumnOption[],
  defaultHidden: readonly string[] = NONE
): ColumnVisibility {
  const initialServerRaw = useInitialColumnPrefs(tableKey)
  const raw = useSyncExternalStore(
    subscribeColumnPrefs,
    () =>
      tableKey === null
        ? null
        : readColumnPrefsWithFallback(tableKey, initialServerRaw),
    () => initialServerRaw
  )
  // Reconcile localStorage and the SSR cookie without destructively wiping a
  // valid cookie when localStorage is empty or unavailable (e.g. private mode).
  useEffect(() => {
    if (tableKey === null) return
    const storedRaw = readColumnPrefs(tableKey)
    if (storedRaw === initialServerRaw) return
    if (storedRaw === null) {
      if (initialServerRaw !== null) {
        backfillColumnPrefs(tableKey, initialServerRaw)
      }
      return
    }
    const parsed = parseHidden(storedRaw)
    if (parsed !== null) {
      syncColumnPrefsCookie(tableKey, parsed)
    }
  }, [initialServerRaw, raw, tableKey])
  // Primitive keys, so a fresh `columns` array per render doesn't recompute.
  const hideableKey = columns
    .filter((c) => c.hideable !== false)
    .map((c) => c.id)
    .join("\n")
  const defaultsKey = defaultHidden.join("\n")
  const hideableSet = useMemo(
    () => new Set(hideableKey ? hideableKey.split("\n") : []),
    [hideableKey]
  )
  const defaultEffective = useMemo(
    () =>
      effectiveHidden(
        null,
        defaultsKey ? defaultsKey.split("\n") : [],
        hideableKey ? hideableKey.split("\n") : []
      ),
    [defaultsKey, hideableKey]
  )
  const hiddenList = useMemo(
    () =>
      effectiveHidden(
        parseHidden(raw),
        defaultsKey ? defaultsKey.split("\n") : [],
        hideableKey ? hideableKey.split("\n") : []
      ),
    [raw, defaultsKey, hideableKey]
  )
  const hidden = useMemo(() => new Set(hiddenList), [hiddenList])
  const isVisible = useCallback((id: string) => !hidden.has(id), [hidden])

  const setVisible = useCallback(
    (id: string, visible: boolean) => {
      if (tableKey === null) return
      // Never write preferences (setting `customised: true`) for a column that
      // cannot be hidden.
      if (!visible && !hideableSet.has(id)) return
      // Read the latest store value rather than closing over render state so
      // back-to-back calls in the same turn don't overwrite each other.
      const latestRaw = readColumnPrefsWithFallback(tableKey, initialServerRaw)
      const defaults = defaultsKey ? defaultsKey.split("\n") : []
      const hideables = hideableKey ? hideableKey.split("\n") : []
      const latestHidden = effectiveHidden(
        parseHidden(latestRaw),
        defaults,
        hideables
      )
      const next = new Set(latestHidden)
      if (visible) next.delete(id)
      else next.add(id)
      writeColumnPrefs(tableKey, [...next])
    },
    [tableKey, initialServerRaw, defaultsKey, hideableKey, hideableSet]
  )
  const reset = useCallback(() => {
    if (tableKey !== null) writeColumnPrefs(tableKey, null)
  }, [tableKey])

  const customised =
    hidden.size !== defaultEffective.length ||
    defaultEffective.some((colId) => !hidden.has(colId))

  return {
    hidden,
    isVisible,
    setVisible,
    reset,
    customised,
    columns,
  }
}

const NONE: readonly string[] = []
