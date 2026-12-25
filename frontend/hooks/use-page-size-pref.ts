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

/**
 * The page size of a list that pages in the browser (`DataTable`,
 * `CardList`): the caller's (`onChange`), or the list's own, remembered under
 * `prefKey`. Always within what the footer's select offers.
 */
export function useRowsPerPage({
  pageSize,
  options,
  prefKey,
  onChange,
}: {
  pageSize: number
  options: readonly number[]
  prefKey: string | null
  onChange?: (pageSize: number) => void
}): [number, (next: number) => void] {
  const finite = options.filter((n) => Number.isFinite(n)).map(Math.trunc)
  const upper = Math.max(MAX_PAGE_SIZE, ...finite)
  const lower = Math.min(MIN_PAGE_SIZE, ...finite.filter((n) => n > 0))
  const given =
    Number.isFinite(pageSize) && pageSize >= 1
      ? Math.min(upper, Math.max(1, Math.trunc(pageSize)))
      : DEFAULT_PAGE_SIZE
  const min = Math.min(lower, given)
  const max = Math.max(upper, given)
  const allowed = useMemo(() => {
    if (options.length === 0) return undefined
    return options.includes(given) ? options : [...options, given]
  }, [options, given])
  const [own, setOwn] = usePageSizePref(onChange ? null : prefKey, given, {
    min,
    max,
    allowed,
  })
  const set = useCallback(
    (next: number) => {
      const clamped = Number.isFinite(next)
        ? Math.min(max, Math.max(min, Math.trunc(next)))
        : given
      if (onChange) onChange(clamped)
      else setOwn(clamped)
    },
    [given, max, min, onChange, setOwn]
  )
  return [onChange ? given : own, set]
}
