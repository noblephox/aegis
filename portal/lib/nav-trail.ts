import {
  ashyStorageKey,
  detectBasePath,
  normalizePath,
  stripBasePath,
} from "@/lib/utils"

/*
 * The in-app trail store (docs/DESIGN_GUIDELINES.md §2): keeps a small
 * stack of the pages visited in this tab so "← Back to ..." retraces the
 * journey instead of always jumping to the section list.
 *
 * Kept in `lib/` (no React/component imports) so hooks such as
 * `useSearchState` can sync URL replacements without depending on kit UI.
 */

export type TrailEntry = { path: string; url: string; title: string }

// Per panel (ashyStorageKey): two panels on one origin keep separate trails.
const KEY = ashyStorageKey("trail")
const LIMIT = 30
let trail: TrailEntry[] = []
let loaded = false
let knownBasePath = ""
const listeners = new Set<() => void>()

/** How this document was opened: "navigate", "reload" or "back_forward". */
export function documentCameBy() {
  const [entry] = performance.getEntriesByType?.("navigation") ?? []
  return (entry as PerformanceNavigationTiming | undefined)?.type
}

function load() {
  if (loaded || typeof window === "undefined") return
  loaded = true
  // A typed URL, a bookmark or a link from another site starts a new
  // journey: "Back to" then means the parent, not some earlier visit. A reload,
  // or Back from another site, goes on with this one.
  const how = documentCameBy()
  let sameOrigin = how === "reload" || how === "back_forward"
  try {
    sameOrigin ||=
      !!document.referrer &&
      new URL(document.referrer).origin === window.location.origin
  } catch {
    sameOrigin = false
  }
  if (!sameOrigin) {
    trail = []
    return
  }
  try {
    const raw = window.sessionStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (Array.isArray(parsed))
      trail = parsed.filter(
        (e): e is TrailEntry =>
          !!e &&
          typeof e.path === "string" &&
          typeof e.url === "string" &&
          typeof e.title === "string"
      )
  } catch {
    trail = []
  }
}

function save(next: TrailEntry[]) {
  trail = next.slice(-LIMIT)
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(trail))
  } catch {
    // Private mode / storage off: the trail lives for this page load only.
  }
  for (const listener of listeners) listener()
}

export function subscribeTrail(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getTrailSnapshot(): readonly TrailEntry[] {
  load()
  return trail
}

// One stable empty array: a fresh [] per call loops useSyncExternalStore.
const NO_ENTRIES: readonly TrailEntry[] = []
export const getServerTrailSnapshot = (): readonly TrailEntry[] => NO_ENTRIES

/**
 * The page's own title: the first part of `document.title`, before the
 * layout template's " · <section> · <product>" suffixes.
 */
function pageTitle() {
  return document.title.split(" · ")[0]?.trim() ?? ""
}

export function recordTrailVisit(path: string, url: string) {
  load()
  if (typeof window !== "undefined") {
    knownBasePath = detectBasePath(window.location.pathname, path)
  }
  const norm = normalizePath(path)
  const top = trail[trail.length - 1]
  const below = trail[trail.length - 2]
  if (top && normalizePath(top.path) === norm) {
    save([...trail.slice(0, -1), { ...top, path, url }])
  } else if (below && normalizePath(below.path) === norm) {
    save([...trail.slice(0, -2), { ...below, path, url }])
  } else {
    save([...trail, { path, url, title: "" }])
  }
}

/**
 * The URL changed without a navigation (history.replaceState: a filter, a
 * sort, a search typed on the page). Next doesn't always re-render the
 * recorder for that, so the writer tells the trail: the top entry, if it is
 * this page, takes the new URL, and "Back to ..." returns with those filters.
 * `useSearchState` calls it after every write; call it after your own
 * replaceState.
 */
export function syncTrailUrl(appPathname?: string) {
  if (typeof window === "undefined") return
  load()
  const path =
    appPathname ?? stripBasePath(window.location.pathname, knownBasePath)
  const url = path + window.location.search
  const top = trail[trail.length - 1]
  if (top && normalizePath(top.path) === normalizePath(path) && top.url !== url)
    save([...trail.slice(0, -1), { ...top, url }])
}

export function retitleTrail(path: string) {
  load()
  const top = trail[trail.length - 1]
  if (!top || normalizePath(top.path) !== normalizePath(path)) return
  const title = pageTitle()
  if (title && title !== top.title)
    save([...trail.slice(0, -1), { ...top, title }])
}

/**
 * What a trail entry was, for "Back to ...": the page's own title (its
 * `metadata.title`, before the template's suffix), else "previous page".
 * Give detail pages a title that says what they are ("Invoice 2041"), and
 * the button reads "Back to Invoice 2041".
 */
export function trailLabel(entry: { path: string; title: string }) {
  return entry.title.split(" · ")[0]?.trim() || "previous page"
}

/** Clears the in-memory and sessionStorage navigation trail (e.g. on vault lock). */
export function clearTrail(): void {
  trail = []
  loaded = false
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(KEY)
    } catch {
      // Ignore storage restrictions.
    }
  }
  for (const listener of listeners) listener()
}
