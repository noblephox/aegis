/**
 * Per-table rows-per-page choice persisted in localStorage, matching
 * `lib/column-prefs.ts` so `DataTable` can read it through
 * `useSyncExternalStore` without hydration mismatches.
 */

import { ashyMeta } from "@/lib/ashy-meta"
import { ashyStorageKey, cookieSecureAttr, slugOf } from "@/lib/utils"

export const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100, 200] as const
export const DEFAULT_PAGE_SIZE = 20
export const MIN_PAGE_SIZE = 10
export const MAX_PAGE_SIZE = 200
/** Wide sanity bounds used at the shared cookie layer so custom table page sizes outside [10, 200] survive SSR reloads and sibling table writes; per-table `usePageSizePref(..., bounds)` enforces table-specific limits. */
export const PAGE_SIZE_COOKIE_SANITY_BOUNDS: PageSizeBounds = {
  min: 1,
  max: 10_000,
}

export type PageSizeBounds = {
  min?: number
  max?: number
  allowed?: readonly number[]
}

export const PAGE_SIZE_PREFS_PREFIX = ashyStorageKey("page-size:")

export function pageSizePrefsCookieName(productName: string): string {
  return `ashy_page_sizes_${slugOf(productName)}`
}

export const PAGE_SIZE_PREFS_COOKIE = pageSizePrefsCookieName(
  ashyMeta.productName
)
const MAX_COOKIE_TABLES = 20
export const MAX_COOKIE_BYTES = 3800
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])

/**
 * Parse the SSR page-size cookie into a plain `{ [tableKey]: pageSize }`
 * object (plain so Next.js RSC Flight can pass it to `TablePrefsProvider`)
 * while rejecting prototype-polluting keys (`__proto__`, `constructor`, `prototype`).
 */
export function parsePageSizePrefsCookie(
  raw: string | undefined,
  options?: PageSizeBounds
): Record<string, number> {
  if (!raw) return {}
  const min = options?.min ?? MIN_PAGE_SIZE
  const max = options?.max ?? MAX_PAGE_SIZE
  const allowed = options?.allowed
  try {
    const decoded = decodeURIComponent(raw)
    const parsed: unknown = JSON.parse(decoded)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (UNSAFE_KEYS.has(k)) continue
      if (
        typeof v === "number" &&
        Number.isInteger(v) &&
        v >= min &&
        v <= max &&
        (!allowed || allowed.includes(v))
      ) {
        out[k] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Server-side helper: read one table's stored pageSize from the page-size cookie. */
export function readPageSizeFromCookie(
  cookieValue: string | undefined,
  tableKey: string,
  options?: PageSizeBounds
): number | undefined {
  const map = parsePageSizePrefsCookie(cookieValue, options)
  return Object.hasOwn(map, tableKey) ? map[tableKey] : undefined
}

function readBrowserCookie(name: string): string | undefined {
  if (typeof document === "undefined") return undefined
  try {
    const prefix = `${name}=`
    for (const part of document.cookie.split(";")) {
      const trimmed = part.trim()
      if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length)
    }
  } catch {
    return undefined
  }
  return undefined
}

export function syncPageSizeCookie(tableKey: string, pageSize: number | null) {
  if (typeof document === "undefined" || UNSAFE_KEYS.has(tableKey)) return
  try {
    const parsed = parsePageSizePrefsCookie(
      readBrowserCookie(PAGE_SIZE_PREFS_COOKIE),
      PAGE_SIZE_COOKIE_SANITY_BOUNDS
    )
    const map: Record<string, number> = Object.create(null)
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== tableKey) map[k] = v
    }
    if (pageSize !== null) {
      map[tableKey] = pageSize
    }
    const keys = Object.keys(map)
    while (keys.length > MAX_COOKIE_TABLES) {
      const idx = keys.findIndex((k) => k !== tableKey)
      if (idx === -1) break
      const [oldest] = keys.splice(idx, 1)
      delete map[oldest]
    }
    const secure = cookieSecureAttr()
    if (keys.length === 0) {
      document.cookie = `${PAGE_SIZE_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
      return
    }
    let encoded = encodeURIComponent(JSON.stringify(map))
    while (encoded.length > MAX_COOKIE_BYTES) {
      const idx = keys.findIndex((k) => k !== tableKey)
      if (idx === -1) {
        // Single entry itself exceeds MAX_COOKIE_BYTES — skip writing rather than corrupting.
        return
      }
      const [oldest] = keys.splice(idx, 1)
      delete map[oldest]
      encoded = encodeURIComponent(JSON.stringify(map))
    }
    if (keys.length === 0) {
      document.cookie = `${PAGE_SIZE_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
      return
    }
    document.cookie = `${PAGE_SIZE_PREFS_COOKIE}=${encoded}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
  } catch {
    // Ignore cookie write errors in restricted contexts.
  }
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

function safeStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined") return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

export function parsePageSize(
  raw: string | null,
  options?: PageSizeBounds
): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  const min = options?.min ?? MIN_PAGE_SIZE
  const max = options?.max ?? MAX_PAGE_SIZE
  if (!Number.isSafeInteger(n) || n < min || n > max) return null
  if (options?.allowed && !options.allowed.includes(n)) return null
  return n
}

const cache = new Map<string, string | null>()
const explicitWrites = new Set<string>()
const listeners = new Set<() => void>()
let listening = false

function notify() {
  for (const listener of listeners) listener()
}

function onStorage(event: StorageEvent) {
  if (event.key === null) {
    cache.clear()
    explicitWrites.clear()
  } else if (event.key.startsWith(PAGE_SIZE_PREFS_PREFIX)) {
    cache.set(event.key, event.newValue)
    explicitWrites.add(event.key)
  } else return
  notify()
}

export function subscribePageSizePrefs(listener: () => void) {
  listeners.add(listener)
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage)
    listening = true
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && listening && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage)
      listening = false
    }
  }
}

export function readPageSizePref(tableKey: string): string | null {
  const key = PAGE_SIZE_PREFS_PREFIX + tableKey
  if (cache.has(key)) return cache.get(key) ?? null
  const storage = safeStorage()
  let raw: string | null = null
  if (storage) {
    try {
      raw = storage.getItem(key)
    } catch {
      raw = null
    }
  }
  cache.set(key, raw)
  return raw
}

export function readPageSizePrefWithFallback(
  tableKey: string,
  fallbackRaw: string | null,
  options?: PageSizeBounds
): string | null {
  const raw = readPageSizePref(tableKey)
  if (raw !== null && parsePageSize(raw, options) !== null) return raw
  if (explicitWrites.has(PAGE_SIZE_PREFS_PREFIX + tableKey)) return null
  return fallbackRaw
}

export function backfillPageSizePref(
  tableKey: string,
  raw: string,
  options?: { force?: boolean }
): void {
  const key = PAGE_SIZE_PREFS_PREFIX + tableKey
  if (explicitWrites.has(key)) return
  const storage = safeStorage()
  try {
    if (storage && (options?.force || storage.getItem(key) === null)) {
      storage.setItem(key, raw)
      cache.set(key, raw)
    }
  } catch {
    // Restricted storage (SecurityError / QuotaExceededError): keep falling back to SSR snapshot.
  }
}

export function writePageSizePref(tableKey: string, pageSize: number) {
  const key = PAGE_SIZE_PREFS_PREFIX + tableKey
  const value = String(pageSize)
  cache.set(key, value)
  explicitWrites.add(key)
  const storage = safeStorage()
  if (storage) {
    try {
      storage.setItem(key, value)
    } catch {
      // Private mode / quota exceeded: kept in memory for this session.
    }
  }
  syncPageSizeCookie(tableKey, pageSize)
  notify()
}

/** Tests only: forget every cached read. */
export function resetPageSizePrefsCache() {
  cache.clear()
  explicitWrites.clear()
}
