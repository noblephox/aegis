/**
 * The command palette's registry (components/kit/command-palette.tsx).
 * Pages add their own commands with `useCommands` while they are mounted;
 * the palette lists them next to the nav, recent pages and the theme.
 *
 * A module store, not context: a page registers from anywhere in its tree
 * without a provider. It changes only in effects (the browser), never during
 * a server render, so no request ever sees another's commands.
 */

export type Command = {
  /** Unique across the panel: "items:refresh-all". A later id replaces an earlier one. */
  id: string
  /** What the row says: "Refresh every stale item". A verb first. */
  label: string
  /** The heading it is listed under; default "This page". */
  group?: string
  /** More words it is found by ("start", "retry"). */
  keywords?: string[]
  /** A rendered icon, e.g. <PlayIcon />. */
  icon?: React.ReactNode
  /** A hint drawn at the row's end ("G S"); the palette doesn't bind it. */
  shortcut?: string
} & (
  | { /** Opens a page. */ href: string; run?: never }
  | { /** Runs after the palette has closed. */ run: () => void; href?: never }
)

let registered: Command[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

/** Adds commands; the returned function removes exactly these again. */
export function registerCommands(commands: readonly Command[]): () => void {
  const added = commands.map((command) => ({ ...command }))
  const ids = new Set(added.map((c) => c.id))
  registered = [...registered.filter((c) => !ids.has(c.id)), ...added]
  emit()
  return () => {
    const mine = new Set(added)
    const next = registered.filter((c) => !mine.has(c))
    if (next.length === registered.length) return
    registered = next
    emit()
  }
}

export function subscribeCommands(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getCommands = (): readonly Command[] => registered
const NONE: readonly Command[] = []
export const getServerCommands = (): readonly Command[] => NONE

// Opening the palette from elsewhere (a header button, a docs example).
const openers = new Set<() => void>()

export function onOpenPalette(open: () => void) {
  openers.add(open)
  return () => {
    openers.delete(open)
  }
}

/** Opens the command palette, if the shell mounted one. */
export function openCommandPalette() {
  for (const open of openers) open()
}

/**
 * The palette's matching: every word typed must appear in the row's label
 * or keywords (substring, any order, case-insensitive). Labels that start
 * with the search rank first (spaces ignored: "filter bar" finds
 * "FilterBar"), then labels holding every word, then keyword matches.
 * Stricter than cmdk's fuzzy default, which let "dar" match "Disable archived
 * records".
 */
export function paletteFilter(
  _value: string,
  search: string,
  keywords: string[] = []
): number {
  const words = search.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) return 1
  const hay = keywords.join(" ").toLowerCase()
  if (!words.every((word) => hay.includes(word))) return 0
  const label = (keywords[0] ?? "").toLowerCase()
  const typed = search.toLowerCase().trim()
  const compact = (text: string) => text.replace(/[\s-]+/g, "")
  // "filter bar" starts "FilterBar" as well as "Filter bar".
  if (label.startsWith(typed) || compact(label).startsWith(compact(typed)))
    return 1
  // Every word in the label itself beats a match through keywords only.
  if (words.every((word) => compact(label).includes(word))) return 0.9
  return hay.split(/\s+/).some((w) => w.startsWith(words[0])) ? 0.8 : 0.5
}

/*
 * Entity search: a panel plugs its own lookup into the palette (a record by
 * name, an item by id). `usePaletteSearch` registers one while the
 * calling component is mounted; the palette calls `search` with what the
 * reader typed, debounced, and aborts the call when the text changes or the
 * palette closes. Results are listed under `name`, before the page commands,
 * and are not filtered again: the source decides what matches.
 */

/** One result of an entity search. */
export type PaletteSearchItem = {
  /** Unique within its source: the entity's id or name. */
  id: string
  /** What the row says: the entity's name, "export-bundler". */
  label: string
  /**
   * The entity's id, quiet and mono right after the label ("item-010"), as
   * NameLine `secondary`: it stays whole, the label truncates. Found by it too.
   */
  secondary?: string
  /** Where Enter goes: "/items/item-07". */
  href: string
  /** A short muted hint at the row's end: "paused · group A". */
  detail?: string
  /** More words it is known by (shown to assistive tech as part of the row's match). */
  keywords?: string[]
}

export type PaletteSearch = {
  /** Unique across the panel: "items". A later id replaces an earlier one. */
  id: string
  /** The group heading and the noun in "Search items for ...": "Items". */
  name: string
  /**
   * Find entities for `query`. Pass `signal` to the request, so a superseded
   * search is cancelled, not just ignored. Return at most a handful (8).
   */
  search: (
    query: string,
    signal: AbortSignal
  ) => Promise<readonly PaletteSearchItem[]>
  /**
   * The full list for a query: adds a "Search items for '...'" row that opens
   * it ("/items?q=alpha"). Leave out for no such row.
   */
  listHref?: (query: string) => string
  /** A rendered icon for the result rows, e.g. <FileTextIcon />. */
  icon?: React.ReactNode
  /** Fewest characters before it searches; default 2. */
  minLength?: number
}

let searches: PaletteSearch[] = []
const searchListeners = new Set<() => void>()

/** Adds an entity search; the returned function removes exactly it again. */
export function registerPaletteSearch(source: PaletteSearch): () => void {
  const added = { ...source }
  searches = [...searches.filter((s) => s.id !== added.id), added]
  for (const listener of searchListeners) listener()
  return () => {
    if (!searches.includes(added)) return
    searches = searches.filter((s) => s !== added)
    for (const listener of searchListeners) listener()
  }
}

export function subscribePaletteSearches(listener: () => void) {
  searchListeners.add(listener)
  return () => {
    searchListeners.delete(listener)
  }
}

export const getPaletteSearches = (): readonly PaletteSearch[] => searches
const NO_SEARCHES: readonly PaletteSearch[] = []
export const getServerPaletteSearches = (): readonly PaletteSearch[] =>
  NO_SEARCHES

/**
 * A static row for the palette that isn't a nav link: a docs section, a
 * reference page. Plain data, so a Server Component layout can pass a list
 * of them (`AppShell paletteIndex`).
 */
export type PaletteEntry = {
  href: string
  label: string
  /** The group heading: the page it belongs to. */
  group: string
  /** More words it is found by: component and hook names in the section. */
  keywords?: string[]
}

/**
 * What a recent page's URL filters by, for its row in "Recent": the
 * search-param values, comma lists split, a flag ("1", "true") as its
 * name, the text search in quotes. Paging and sort are left out: they
 * don't change what the list holds.
 *
 *   recentFilters("/items?status=failed&group=alpha,beta&q=test")
 *   // "failed, alpha, beta, “test”"
 */
export function recentFilters(url: string): string {
  const at = url.indexOf("?")
  if (at < 0) return ""
  const params = new URLSearchParams(url.slice(at + 1))
  const parts: string[] = []
  for (const [key, raw] of params) {
    if (IGNORED_PARAMS.has(key) || !raw) continue
    const values = key === "q" || key === "search" ? [raw] : raw.split(",")
    for (const value of values) {
      if (key === "q" || key === "search") parts.push(`“${value}”`)
      else if (value === "1" || value === "true") parts.push(key)
      else parts.push(value)
    }
  }
  return parts.join(", ")
}
const IGNORED_PARAMS = new Set(["sort", "order", "cursor", "page", "limit"])
