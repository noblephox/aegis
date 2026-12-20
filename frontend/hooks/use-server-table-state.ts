"use client"

import { useCallback, useState } from "react"

import { usePageSizePref } from "@/hooks/use-page-size-pref"
import { clearSearchParam } from "@/hooks/use-search-state"
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
} from "@/lib/page-size-prefs"
import { parsePageParam } from "@/lib/sort-url"

export type ServerPageMetrics = {
  /** Total number of pages (at least 1). */
  totalPages: number
  /** 1-based current page clamped to `1..totalPages`. */
  page: number
  /** 0-based row offset before the current page. */
  offset: number
  hasPrev: boolean
  hasNext: boolean
}

/**
 * Pure helper computing clamped pagination metrics for a server-paged table
 * response (`total`, `page`, `pageSize`).
 */
export function clampServerPage(
  total: number,
  page: number | string | null | undefined,
  pageSize: number
): ServerPageMetrics {
  const safeSize =
    Number.isFinite(pageSize) && pageSize > 0
      ? Math.trunc(pageSize)
      : DEFAULT_PAGE_SIZE
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize))
  const clamped = Math.min(totalPages, parsePageParam(page))
  return {
    totalPages,
    page: clamped,
    offset: (clamped - 1) * safeSize,
    hasPrev: clamped > 1,
    hasNext: clamped < totalPages,
  }
}

export type UseServerTableStateOptions = {
  /** Persistence key for localStorage + SSR cookie (`null` disables persistence). */
  tableKey: string | null
  /** Initial page size (typically `initial.pageSize`; defaults to `DEFAULT_PAGE_SIZE`). */
  initialPageSize?: number
  /** Optional one-shot URL override (`?pageSize=...`) parsed on the server page. */
  urlPageSize?: number
  /** Optional URL key prefix (e.g. `"ev_"` -> strips `ev_pageSize` on change). */
  prefix?: string
  /** Explicit URL query param name to strip on page-size change (overrides `prefix`). */
  pageSizeParam?: string
  /** Allowed page-size choices (defaults to `DEFAULT_PAGE_SIZE_OPTIONS`). */
  pageSizeOptions?: readonly number[]
  /** Minimum clamped page size (defaults to `MIN_PAGE_SIZE`). */
  min?: number
  /** Maximum clamped page size (defaults to `MAX_PAGE_SIZE`). */
  max?: number
  /** Called with `1` when the operator picks a new page size (e.g. `(page) => setParams({ page: String(page) })`). */
  onPageChange?: (page: number) => void
}

export type ServerTableState = {
  /** Active rows-per-page (URL override if active, else persisted preference). */
  pageSize: number
  /** Persisted rows-per-page preference (ignoring any URL override). */
  prefPageSize: number
  /** Change handler for `<PageSizeSelect>`: clears URL override, persists preference, strips `?pageSize=`, and resets to page 1. */
  handlePageSizeChange: (next: number) => void
  /** Compute clamped `page`, `totalPages`, `offset`, `hasPrev`, `hasNext` for a server response. */
  clampedPage: (
    total: number,
    page: number | string | null | undefined,
    responsePageSize?: number
  ) => ServerPageMetrics
}

function normalizeOverride(
  value: number | undefined,
  min: number,
  max: number
): number | null {
  if (value === undefined || !Number.isFinite(value)) return null
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/**
 * Shared page-size preference, URL override reconciliation, and clamped-page
 * math for server-paged `ListTable` screens.
 *
 * Encapsulates:
 * - `usePageSizePref` clamped to `[MIN_PAGE_SIZE, MAX_PAGE_SIZE]` (10..200)
 *   and validated against `DEFAULT_PAGE_SIZE_OPTIONS`
 * - One-shot `?pageSize=` (or `?<prefix>_pageSize=`) URL override reconciliation
 * - `handlePageSizeChange` clearing the URL override via `clearSearchParam`
 *   and resetting pagination to page 1
 * - `clampedPage(total, page, responsePageSize)` for `<Pager>` props
 */
export function useServerTableState({
  tableKey,
  initialPageSize = DEFAULT_PAGE_SIZE,
  urlPageSize,
  prefix,
  pageSizeParam,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  min = MIN_PAGE_SIZE,
  max = MAX_PAGE_SIZE,
  onPageChange,
}: UseServerTableStateOptions): ServerTableState {
  const [prefPageSize, setPrefPageSize] = usePageSizePref(
    tableKey,
    initialPageSize,
    { min, max, allowed: pageSizeOptions }
  )

  const normalizedUrlOverride = normalizeOverride(urlPageSize, min, max)
  const [overridePageSize, setOverridePageSize] = useState<number | null>(
    normalizedUrlOverride
  )
  const [seenUrlOverride, setSeenUrlOverride] = useState<number | null>(
    normalizedUrlOverride
  )
  if (seenUrlOverride !== normalizedUrlOverride) {
    setSeenUrlOverride(normalizedUrlOverride)
    setOverridePageSize(normalizedUrlOverride)
  }

  const pageSize = overridePageSize ?? prefPageSize
  const cleanPrefix = prefix?.replace(/_+$/, "") ?? ""
  const resolvedPageSizeParam =
    pageSizeParam ?? (cleanPrefix ? `${cleanPrefix}_pageSize` : "pageSize")

  const handlePageSizeChange = useCallback(
    (next: number) => {
      setOverridePageSize(null)
      setPrefPageSize(next)
      clearSearchParam(resolvedPageSizeParam)
      onPageChange?.(1)
    },
    [onPageChange, resolvedPageSizeParam, setPrefPageSize]
  )

  const clampedPage = useCallback(
    (
      total: number,
      page: number | string | null | undefined,
      responsePageSize?: number
    ) => clampServerPage(total, page, responsePageSize ?? pageSize),
    [pageSize]
  )

  return {
    pageSize,
    prefPageSize,
    handlePageSizeChange,
    clampedPage,
  }
}
