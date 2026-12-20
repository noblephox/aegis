"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import { useInitialPageSizePref } from "@/components/kit/table-prefs-provider"
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  backfillPageSizePref,
  parsePageSize,
  readPageSizePref,
  readPageSizePrefWithFallback,
  subscribePageSizePrefs,
  syncPageSizeCookie,
  writePageSizePref,
  type PageSizeBounds,
} from "@/lib/page-size-prefs"

/**
 * Per-table rows-per-page preference persisted in `localStorage` and mirrored
 * to the `ashy_page_sizes_<slug>` SSR cookie (read by `TablePrefsProvider`) so hard
 * reloads and sidebar navigation preserve the chosen density with zero flash.
 */
export function usePageSizePref(
  tableKey: string | null,
  defaultSize: number,
  options?: PageSizeBounds
): [number, (next: number) => void] {
  const min = options?.min ?? MIN_PAGE_SIZE
  const max = options?.max ?? MAX_PAGE_SIZE
  const allowedKey = options?.allowed ? options.allowed.join(",") : ""
  const bounds = useMemo<PageSizeBounds>(
    () => ({
      min,
      max,
      allowed: allowedKey
        ? allowedKey.split(",").map((part) => Number(part))
        : undefined,
    }),
    [allowedKey, max, min]
  )
  const finiteDefault = Number.isFinite(defaultSize)
    ? Math.trunc(defaultSize)
    : DEFAULT_PAGE_SIZE
  const safeDefault = Math.min(max, Math.max(min, finiteDefault))

  const initialServerRaw = useInitialPageSizePref(tableKey)
  const storedRaw = useSyncExternalStore(
    subscribePageSizePrefs,
    () =>
      tableKey
        ? readPageSizePrefWithFallback(tableKey, initialServerRaw, bounds)
        : null,
    () => initialServerRaw
  )
  const stored = parsePageSize(storedRaw, bounds)
  useEffect(() => {
    if (!tableKey) return
    const localRaw = readPageSizePref(tableKey)
    if (localRaw === initialServerRaw) return
    const parsedLocal = parsePageSize(localRaw, bounds)
    if (parsedLocal === null) {
      if (
        initialServerRaw !== null &&
        parsePageSize(initialServerRaw, bounds) !== null
      ) {
        backfillPageSizePref(tableKey, initialServerRaw, {
          force: localRaw !== null,
        })
      }
      return
    }
    syncPageSizeCookie(tableKey, parsedLocal)
  }, [bounds, initialServerRaw, storedRaw, tableKey])

  const [localSize, setLocalSize] = useState(safeDefault)
  const [defaultSeen, setDefaultSeen] = useState(safeDefault)
  if (defaultSeen !== safeDefault) {
    setDefaultSeen(safeDefault)
    setLocalSize(safeDefault)
  }

  const value =
    stored !== null
      ? Math.min(max, Math.max(min, Math.trunc(stored)))
      : localSize

  const setValue = useCallback(
    (next: number) => {
      const finiteNext = Number.isFinite(next)
        ? Math.trunc(next)
        : safeDefault
      const clamped = Math.min(max, Math.max(min, finiteNext))
      if (tableKey) {
        writePageSizePref(tableKey, clamped)
      } else {
        setLocalSize(clamped)
      }
    },
    [max, min, safeDefault, tableKey]
  )

  return [value, setValue]
}
