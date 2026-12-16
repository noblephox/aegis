/**
 * Which columns a table shows, remembered per table in localStorage
 * (DESIGN.md §7 Tables). Pure parsing plus a tiny store,
 * so `useColumnVisibility` can read it through `useSyncExternalStore`.
 *
 * - Key: `kit:<panel>:columns:<tableKey>` (`ashyStorageKey`, so panels on
 *   one origin don't share choices); value `{"v":1,"hidden":["region"]}`.
 *   A choice stored under the old unprefixed `kit:columns:<tableKey>` is
 *   moved over on first read.
 *   Only hidden ids are kept: a column added later shows by default.
 * - Storage can be missing (SSR), refused (private mode, a SecurityError on
 *   access) or hold anything (an older schema, a hand edit). Every access is
 *   wrapped; a bad value reads as "no choice made" and the table's defaults
 *   apply. When writes fail the choice lives in memory for this page load.
 * - Reads are cached per key and refreshed by the `storage` event, so another
 *   tab's change shows up here too.
 */

import { ashyMeta } from "@/lib/ashy-meta"
import { ashyStorageKey, slugOf } from "@/lib/utils"

export const COLUMN_PREFS_PREFIX = ashyStorageKey("columns:")

export function columnPrefsCookieName(productName: string): string {
  return `ashy_cols_${slugOf(productName)}`
}

/** Compact panel-scoped SSR cookie mirroring hidden columns so reloads never flash hidden cols. */
export const COLUMN_PREFS_COOKIE = columnPrefsCookieName(ashyMeta.productName)
/** Before 1.3: shared by every panel on the origin. Read once to migrate. */
const LEGACY_PREFIX = "kit:columns:"
const VERSION = 1
const MAX_COOKIE_TABLES = 20
export const MAX_COOKIE_BYTES = 3800
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])

/**
 * Parse the SSR column-prefs cookie into a plain `{ [tableKey]: hiddenIds }`
 * object (plain so Next.js RSC Flight can pass it to `TablePrefsProvider`)
 * while rejecting prototype-polluting keys (`__proto__`, `constructor`, `prototype`).
 */
export function parseColumnPrefsCookie(
  raw: string | undefined
): Record<string, string[]> {
  if (!raw) return {}
  try {
    const decoded = decodeURIComponent(raw)
    const parsed: unknown = JSON.parse(decoded)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (UNSAFE_KEYS.has(k) || !Array.isArray(v)) continue
      out[k] = [
        ...new Set(v.filter((id): id is string => typeof id === "string")),
      ].sort()
    }
    return out
  } catch {
    return {}
  }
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

export function syncColumnPrefsCookie(
  tableKey: string,
  hidden: readonly string[] | null
) {
  if (typeof document === "undefined" || UNSAFE_KEYS.has(tableKey)) return
  try {
    const parsed = parseColumnPrefsCookie(readBrowserCookie(COLUMN_PREFS_COOKIE))
    const map: Record<string, string[]> = Object.create(null)
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== tableKey) map[k] = v
    }
    if (hidden !== null) {
      map[tableKey] = [...new Set(hidden)].sort()
    }
    const keys = Object.keys(map)
    while (keys.length > MAX_COOKIE_TABLES) {
      const idx = keys.findIndex((k) => k !== tableKey)
      if (idx === -1) break
      const [oldest] = keys.splice(idx, 1)
      delete map[oldest]
    }
    const secure = window.location.protocol === "https:" ? "; Secure" : ""
    if (keys.length === 0) {
      document.cookie = `${COLUMN_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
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
      document.cookie = `${COLUMN_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
      return
    }
    document.cookie = `${COLUMN_PREFS_COOKIE}=${encoded}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
  } catch {
    // Restricted cookie environments: localStorage + in-memory cache still work.
  }
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

/** localStorage, or null when there is none or touching it throws. */
export function safeStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined") return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

/** A stored value → hidden column ids, or null for "nothing valid stored". */
export function parseHidden(raw: string | null): string[] | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (
      !value ||
      typeof value !== "object" ||
      (value as { v?: unknown }).v !== VERSION
    )
      return null
    const hidden = (value as { hidden?: unknown }).hidden
    if (!Array.isArray(hidden)) return null
    return [
      ...new Set(hidden.filter((id): id is string => typeof id === "string")),
    ]
  } catch {
    return null
  }
}

export function serializeHidden(hidden: readonly string[]): string {
  return JSON.stringify({ v: VERSION, hidden: [...new Set(hidden)].sort() })
}

/**
 * What the table hides: the stored choice (or the defaults when there is
 * none), minus columns that may not be hidden and ids the table no longer has.
 */
export function effectiveHidden(
  stored: readonly string[] | null,
  defaults: readonly string[],
  hideable: readonly string[]
): string[] {
  const allowed = new Set(hideable)
  return (stored ?? defaults).filter((id) => allowed.has(id))
}

// The store. `undefined` in the cache means "not read yet".
const cache = new Map<string, string | null>()
// Tracks keys explicitly written (or reset) in this session so an intentional
// `reset()` does not fall back to the stale SSR cookie snapshot.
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
  } else if (event.key.startsWith(COLUMN_PREFS_PREFIX)) {
    cache.set(event.key, event.newValue)
    explicitWrites.add(event.key)
  } else return
  notify()
}

export function subscribeColumnPrefs(listener: () => void) {
  listeners.add(listener)
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage)
    listening = true
  }
  return () => {
    listeners.delete(listener)
    if (listening && listeners.size === 0) {
      window.removeEventListener("storage", onStorage)
      listening = false
    }
  }
}

/** The raw stored string for a table (a stable snapshot: a primitive). */
export function readColumnPrefs(
  tableKey: string,
  storage: StorageLike | null = safeStorage()
): string | null {
  const key = COLUMN_PREFS_PREFIX + tableKey
  if (cache.has(key)) return cache.get(key) ?? null
  let raw: string | null = null
  try {
    raw = storage?.getItem(key) ?? null
    if (raw === null && storage) {
      const legacy = storage.getItem(LEGACY_PREFIX + tableKey)
      if (legacy !== null) {
        storage.setItem(key, legacy)
        storage.removeItem(LEGACY_PREFIX + tableKey)
        raw = legacy
      }
    }
  } catch {
    raw = null
  }
  cache.set(key, raw)
  return raw
}

/**
 * Read the client snapshot, falling back to the SSR cookie snapshot when
 * `localStorage` is empty or unavailable (unless the user explicitly reset).
 */
export function readColumnPrefsWithFallback(
  tableKey: string,
  fallbackRaw: string | null
): string | null {
  const raw = readColumnPrefs(tableKey)
  if (raw !== null) return raw
  if (explicitWrites.has(COLUMN_PREFS_PREFIX + tableKey)) return null
  return fallbackRaw
}

/**
 * Best-effort backfill of `localStorage` from the SSR cookie snapshot when
 * `localStorage` was cleared or empty on mount. Never wipes the cookie.
 */
export function backfillColumnPrefs(tableKey: string, raw: string): void {
  const key = COLUMN_PREFS_PREFIX + tableKey
  if (explicitWrites.has(key)) return
  const storage = safeStorage()
  try {
    if (storage && storage.getItem(key) === null) {
      storage.setItem(key, raw)
      cache.set(key, raw)
    }
  } catch {
    // Restricted storage (SecurityError / QuotaExceededError): keep falling back to SSR snapshot.
  }
}

/** Store a choice (`null` forgets it: back to the table's defaults). */
export function writeColumnPrefs(
  tableKey: string,
  hidden: readonly string[] | null,
  storage?: StorageLike | null
): void {
  const customStorage = storage !== undefined
  const targetStorage = customStorage ? storage : safeStorage()
  const key = COLUMN_PREFS_PREFIX + tableKey
  const raw = hidden === null ? null : serializeHidden(hidden)
  cache.set(key, raw)
  explicitWrites.add(key)
  try {
    if (raw === null) targetStorage?.removeItem(key)
    else targetStorage?.setItem(key, raw)
  } catch {
    // Quota or private mode: the choice lasts for this page load (the cache).
  }
  if (!customStorage) {
    syncColumnPrefsCookie(tableKey, hidden)
  }
  notify()
}

/** Tests only: forget every cached read. */
export function resetColumnPrefsCache() {
  cache.clear()
  explicitWrites.clear()
}
