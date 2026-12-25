"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"

import { syncTrailUrl } from "@/lib/nav-trail"
import {
  normalizeSortToken,
  parsePageParam,
  resolveLegacySort,
} from "@/lib/sort-url"

/**
 * Filters, sort and page that belong in the URL, so Back, reload and shared
 * links restore them. Writes with history.replaceState, which Next keeps in
 * sync with useSearchParams without a navigation (no lost keystrokes, no
 * scroll jump, no history entry per change). Defaults are left out of the URL.
 *
 * Next applies the replaced URL to useSearchParams in a transition, which a
 * busy page can hold back for a moment; the values just written are returned
 * at once (until the URL catches up), so chips and selects never lag.
 *
 * The component reading it must sit inside <Suspense>.
 *
 *   const [params, setParams] = useSearchState({ q: "", state: "all" })
 *   setParams({ q: "billing" })
 */
type PendingSearch<K extends string> = {
  targetKey: string
  inFlight: readonly string[]
  values: Partial<Record<K, string>>
}

export function preserveUserHistoryState(state: unknown): unknown {
  if (!state || typeof state !== "object") return state
  // Next.js treats a replaceState payload with its own __NA / _N markers as an
  // internal call and skips syncing useSearchParams(). Strip those markers so
  // Next copies its internal fields fresh and updates useSearchParams(), while
  // keeping user/kit marks such as LeaveGuard's __kitLeaveGuard.
  const copy: Record<string, unknown> = {}
  let hasUserKey = false
  for (const [key, value] of Object.entries(state)) {
    if (key === "__NA" || key === "_N" || key.startsWith("__PRIVATE_NEXTJS_")) {
      continue
    }
    copy[key] = value
    hasUserKey = true
  }
  return hasUserKey ? copy : null
}

/**
 * Remove a single URL query parameter in place via `history.replaceState`
 * (preserving user/kit history state such as LeaveGuard) and sync the nav
 * trail so "Back to ..." does not restore the stripped override.
 */
export function clearSearchParam(key: string): void {
  if (typeof window === "undefined") return
  const params = new URLSearchParams(window.location.search)
  if (!params.has(key)) return
  params.delete(key)
  const qs = params.toString()
  window.history.replaceState(
    preserveUserHistoryState(window.history.state),
    "",
    `${qs ? `${window.location.pathname}?${qs}` : window.location.pathname}${window.location.hash}`
  )
  syncTrailUrl()
}

function mergePending<K extends string>(
  prev: PendingSearch<K> | null,
  seen: string,
  qs: string,
  written: Partial<Record<K, string>>
): PendingSearch<K> {
  const carry =
    prev !== null && seen !== prev.targetKey && prev.inFlight.includes(seen)
  const base = carry ? prev.inFlight : [seen]
  const inFlight = base.includes(qs) ? base : [...base, qs]
  return {
    targetKey: qs,
    inFlight,
    values: { ...(carry ? prev.values : {}), ...written },
  }
}

/**
 * Build a reset patch from a `useSearchState` defaults object that clears
 * search and filters (and resets `page`) while preserving `sort` and any
 * extra `keep` keys (e.g. a view `tab`).
 */
export function filterResetDefaults<K extends string>(
  defaults: Record<K, string>,
  keep: readonly K[] = []
): Partial<Record<K, string>> {
  const preserve = new Set<string>(["sort", ...keep])
  const patch: Partial<Record<K, string>> = {}
  for (const key of Object.keys(defaults) as K[]) {
    if (preserve.has(key)) continue
    patch[key] = defaults[key]
  }
  return patch
}

export function useSearchState<K extends string>(
  defaults: Record<K, string>,
  options?: {
    /** Optional key prefix for pages with multiple URL-backed tables (e.g. `prefix: "orders"` -> `orders_page`). */
    prefix?: string
    /**
     * Accept legacy `?sort=<field>&dir=<asc|desc>` URLs once: resolve to the
     * signed `?sort=-<field>` token immediately during render and rewrite the
     * URL in place via `history.replaceState` (no extra history entry).
     */
    legacySortDir?: boolean
    /**
     * Allowed sortable field names for the `sort` key (unsigned, e.g.
     * `["at", "actor", "target"]`). Unrecognized tokens fall back to
     * `defaults.sort` immediately on render and are normalized in place via
     * `history.replaceState`; so is `none`, which older links hold.
     */
    sortFields?: readonly string[]
  }
): [Record<K, string>, (next: Partial<Record<K, string>>) => void, () => void] {
  const cleanPrefix = options?.prefix?.replace(/_+$/, "") ?? ""
  const prefix = cleanPrefix ? `${cleanPrefix}_` : ""
  const legacySortDir = Boolean(options?.legacySortDir)
  const sortFields = options?.sortFields
  const sortParamKey = `${prefix}sort`
  const dirParamKey = `${prefix}dir`
  const pageParamKey = `${prefix}page`
  const search = useSearchParams()
  const pathname = usePathname()
  const latestDefaults = useRef(defaults)
  const latestSortFields = useRef(sortFields)
  useEffect(() => {
    latestDefaults.current = defaults
    latestSortFields.current = sortFields
  })

  // Track only this hook's own keys so sibling prefixed useSearchState hooks on
  // the same page never drop each other's optimistic overlay during concurrent updates.
  const ownKeys = Object.keys(defaults) as K[]
  const hasSortDefault = Object.hasOwn(defaults, "sort")
  const trackLegacyDir = legacySortDir && hasSortDefault
  const hasLegacyDir = trackLegacyDir && search.has(dirParamKey)
  const trackSortFields = Boolean(sortFields) && hasSortDefault
  const normalizePage =
    Object.hasOwn(defaults, "page") && defaults["page" as K] === "1"
  const rawPageParam = normalizePage ? search.get(pageParamKey) : null
  const normalizedPageParam =
    rawPageParam !== null ? String(parsePageParam(rawPageParam)) : null
  const rawSortParam = search.get(sortParamKey)
  const normalizedSortParam =
    hasLegacyDir || trackSortFields
      ? (() => {
          const defaultSort = defaults["sort" as K]
          const resolved = hasLegacyDir
            ? resolveLegacySort(
                rawSortParam,
                search.get(dirParamKey),
                defaultSort
              )
            : rawSortParam
          return sortFields
            ? normalizeSortToken(resolved, sortFields, defaultSort)
            : (resolved ?? defaultSort)
        })()
      : null
  const legacyDirKey = hasLegacyDir
    ? `${rawSortParam ?? ""}|${search.get(dirParamKey) ?? ""}`
    : null
  const badPageKey =
    rawPageParam !== null && rawPageParam !== normalizedPageParam
      ? rawPageParam
      : null
  const badSortKey =
    trackSortFields &&
    rawSortParam !== null &&
    normalizedSortParam !== null &&
    rawSortParam !== normalizedSortParam
      ? rawSortParam
      : null
  const normalizeKey =
    legacyDirKey !== null || badPageKey !== null || badSortKey !== null
      ? `${legacyDirKey ?? ""}|${badPageKey ?? ""}|${badSortKey ?? ""}`
      : null
  const ownSlice = (source: URLSearchParams) => {
    const out = new URLSearchParams()
    for (const key of ownKeys) {
      const paramKey = `${prefix}${key}`
      const v = source.get(paramKey)
      if (v !== null) out.set(paramKey, v)
    }
    if (trackLegacyDir) {
      const dir = source.get(dirParamKey)
      if (dir !== null) out.set(dirParamKey, dir)
    }
    return out.toString()
  }
  const searchKey = ownSlice(search)
  const [pending, setPending] = useState<PendingSearch<K> | null>(null)
  const [prevSearchKey, setPrevSearchKey] = useState(searchKey)
  if (prevSearchKey !== searchKey) {
    setPrevSearchKey(searchKey)
    if (
      pending &&
      (searchKey === pending.targetKey || !pending.inFlight.includes(searchKey))
    ) {
      setPending(null)
    }
  }
  const overlay: Partial<Record<K, string>> =
    pending &&
    searchKey !== pending.targetKey &&
    pending.inFlight.includes(searchKey)
      ? pending.values
      : {}
  const latestSearch = useRef(searchKey)
  useEffect(() => {
    latestSearch.current = searchKey
  })

  const values = Object.fromEntries(
    ownKeys.map((key) => {
      if (overlay[key] !== undefined) return [key, overlay[key]]
      if (key === "sort" && normalizedSortParam !== null) {
        return [key, normalizedSortParam]
      }
      if (key === "page" && normalizedPageParam !== null) {
        return [key, normalizedPageParam]
      }
      return [key, search.get(`${prefix}${key}`) ?? defaults[key]]
    })
  ) as Record<K, string>

  const set = useCallback(
    (next: Partial<Record<K, string>>) => {
      const prevQs = window.location.search.replace(/^\?/, "")
      const params = new URLSearchParams(window.location.search)
      const seen = latestSearch.current
      const written: Partial<Record<K, string>> = {}
      const activeSortFields = latestSortFields.current
      if (Object.hasOwn(latestDefaults.current, "sort")) {
        const defaultSort = latestDefaults.current["sort" as K]
        if (legacySortDir && params.has(dirParamKey)) {
          const legacyResolved = resolveLegacySort(
            params.get(sortParamKey),
            params.get(dirParamKey),
            defaultSort
          )
          const resolved = activeSortFields
            ? normalizeSortToken(legacyResolved, activeSortFields, defaultSort)
            : legacyResolved
          params.delete(dirParamKey)
          if (!resolved || resolved === defaultSort) {
            params.delete(sortParamKey)
          } else {
            params.set(sortParamKey, resolved)
          }
          written["sort" as K] = resolved
        } else if (activeSortFields && params.has(sortParamKey)) {
          const raw = params.get(sortParamKey)
          const resolved = normalizeSortToken(raw, activeSortFields, defaultSort)
          if (raw !== resolved) {
            if (!resolved || resolved === defaultSort) {
              params.delete(sortParamKey)
            } else {
              params.set(sortParamKey, resolved)
            }
            written["sort" as K] = resolved
          }
        }
      }
      if (
        Object.hasOwn(latestDefaults.current, "page") &&
        latestDefaults.current["page" as K] === "1" &&
        params.has(pageParamKey)
      ) {
        const raw = params.get(pageParamKey)
        const normalized = String(parsePageParam(raw))
        if (raw !== normalized) {
          if (normalized === latestDefaults.current["page" as K]) {
            params.delete(pageParamKey)
          } else {
            params.set(pageParamKey, normalized)
          }
          written["page" as K] = normalized
        }
      }
      for (const [key, value] of Object.entries(next) as [K, string][]) {
        const paramKey = `${prefix}${key}`
        if (
          value === undefined ||
          value === "" ||
          value === latestDefaults.current[key]
        ) {
          params.delete(paramKey)
          written[key] = latestDefaults.current[key]
        } else {
          params.set(paramKey, value)
          written[key] = value
        }
      }
      const qs = params.toString()
      if (qs === prevQs) return
      const ownNext = new URLSearchParams()
      for (const key of Object.keys(latestDefaults.current) as K[]) {
        const paramKey = `${prefix}${key}`
        const v = params.get(paramKey)
        if (v !== null) ownNext.set(paramKey, v)
      }
      setPending((p) => mergePending(p, seen, ownNext.toString(), written))
      const hash = window.location.hash
      // Keep user/kit marks (LeaveGuard) without re-sending Next's internal
      // __NA/_N flags, which would cause Next to skip syncing useSearchParams().
      window.history.replaceState(
        preserveUserHistoryState(window.history.state),
        "",
        `${qs ? `${window.location.pathname}?${qs}` : window.location.pathname}${hash}`
      )
      // "Back to ..." returns with these filters (the trail's top entry).
      syncTrailUrl(pathname)
    },
    [
      dirParamKey,
      legacySortDir,
      pageParamKey,
      pathname,
      prefix,
      setPending,
      sortParamKey,
    ]
  )

  const resetFilters = useCallback(() => {
    set(filterResetDefaults(latestDefaults.current))
  }, [set])

  useEffect(() => {
    if (normalizeKey === null) return
    set({})
  }, [normalizeKey, set])

  return [values, set, resetFilters]
}
