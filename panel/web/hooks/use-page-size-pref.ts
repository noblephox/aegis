"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

import { useInitialPageSizePref } from "@/components/kit/table-prefs-provider"
import {
  backfillPageSizePref,
  parsePageSize,
  readPageSizePref,
  readPageSizePrefWithFallback,
  subscribePageSizePrefs,
  syncPageSizeCookie,
  writePageSizePref,
} from "@/lib/page-size-prefs"

/**
 * Per-table rows-per-page preference persisted in `localStorage` and mirrored
 * to the `ashy_page_sizes_<slug>` SSR cookie (read by `TablePrefsProvider`) so hard
 * reloads and sidebar navigation preserve the chosen density with zero flash.
 */
export function usePageSizePref(
  tableKey: string | null,
  defaultSize: number,
  options?: { min?: number; max?: number }
): [number, (next: number) => void] {
  const min = options?.min ?? 1
  const max = options?.max ?? 500
  const safeDefault = Math.min(max, Math.max(min, Math.trunc(defaultSize)))

  const initialServerRaw = useInitialPageSizePref(tableKey)
  const storedRaw = useSyncExternalStore(
    subscribePageSizePrefs,
    () =>
      tableKey
        ? readPageSizePrefWithFallback(tableKey, initialServerRaw)
        : null,
    () => initialServerRaw
  )
  const stored = parsePageSize(storedRaw)
  useEffect(() => {
    if (!tableKey) return
    const localRaw = readPageSizePref(tableKey)
    if (localRaw === initialServerRaw) return
    if (localRaw === null) {
      if (initialServerRaw !== null) {
        backfillPageSizePref(tableKey, initialServerRaw)
      }
      return
    }
    const parsed = parsePageSize(localRaw)
    if (parsed !== null) {
      syncPageSizeCookie(tableKey, parsed)
    }
  }, [initialServerRaw, storedRaw, tableKey])

  const [localSize, setLocalSize] = useState(safeDefault)
  const [defaultSeen, setDefaultSeen] = useState(safeDefault)
  if (defaultSeen !== safeDefault) {
    setDefaultSeen(safeDefault)
    setLocalSize(safeDefault)
  }

  const value =
    stored !== null ? Math.min(max, Math.max(min, Math.trunc(stored))) : localSize

  const setValue = useCallback(
    (next: number) => {
      const clamped = Math.min(max, Math.max(min, Math.trunc(next)))
      if (tableKey) {
        writePageSizePref(tableKey, clamped)
      } else {
        setLocalSize(clamped)
      }
    },
    [max, min, tableKey]
  )

  return [value, setValue]
}
