"use client"

import { useEffect, useRef, useSyncExternalStore } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ChevronLeftIcon } from "lucide-react"

import { toastsOnPageChange } from "@/components/ui/toast"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { onApiWrite } from "@/lib/api"
import { rowPlaceOf, scrollToRow, type RowPlace } from "@/lib/list-turn"
import {
  getServerTrailSnapshot,
  getTrailSnapshot,
  recordTrailVisit,
  retitleTrail,
  subscribeTrail,
  syncTrailUrl,
  trailLabel,
  type TrailEntry,
} from "@/lib/nav-trail"
import { onPageOpening } from "@/lib/page-opening"
import { placeOnLoad } from "@/lib/scroll-before-paint"
import {
  ashyStorageKey,
  detectBasePath,
  normalizePath,
  stripBasePath,
} from "@/lib/utils"

export { syncTrailUrl, trailLabel, type TrailEntry }

/*
 * Scroll memory. The page scroller is #main, not the window, so neither the
 * browser nor Next brings a page back to where it was left. Where #main stands
 * is written (memory at once, sessionStorage a moment later) on every scroll
 * and when another page is asked for, from the moment the shell is alive, under
 * two names: the browser's key of the history entry, which Back and Forward
 * read, so two visits to one list keep two places; and the URL, where it was
 * left last, which the back link reads (it opens the address anew). A way back
 * is asked for first (`asked`: which page, which place) and waits for that page
 * as long as it takes; opening any other page takes its turn. The first paint
 * of that page is at its place: it is put there as soon as more than a skeleton
 * is in, also while a table's rows are being asked for again (aria-busy), and
 * held there until no request runs, the link of the page you left has the focus
 * and its width has been the same for a moment (the other shell folds its
 * sidebar first). A list that is drawn the other way by then (phone rows or a
 * table: the phone was turned meanwhile) has rows of another height, so the
 * place also knows a row: the one that was opened, else the first in view, and it
 * stands where it stood. Drawn the same way, the pixel is what counts. The rows
 * are in memory only; a new document goes by the pixel. What ends the holding is
 * the reader scrolling, pressing or typing, or 10s of a page that loads nothing
 * and never gets that far. A way back Next must load as a new document leaves a
 * mark for it (lib/scroll-before-paint.ts). Any other page starts at its top
 * (ShellScrollReset) and writes that down.
 */
const SCROLL_KEY = ashyStorageKey("scroll")
const BACK_KEY = `${SCROLL_KEY}:back`
const SCROLL_SAVE_DEBOUNCE_MS = 150
/** A page at its place is held there until it was as wide for this long. */
const SETTLED_MS = 500
/** A loaded page that is still too short, or has no rows, is given up then. */
const GIVE_UP_MS = 10_000
let positions: Record<string, number> = {}
/** The row of a place, under its two names, from when its page was left. */
const rowPlaces = new Map<string, RowPlace | undefined>()
let positionsLoaded = false
let knownBasePath = ""
let scrollSaveTimer = 0
let scrollDirty = false
/** The page on screen. The address is ahead of it while another one loads. */
let here: { url: string; path: string; key: string; hash: string } | null = null
/** What holds the rows of a list: a table's, or its cards on a phone. */
const ROWS = ["list-table", "data-table", "card-list"]
  .map((slot) => `#main [data-slot="${slot}"] :is(tbody, ul)`)
  .join()
/** Nothing of the page is here yet: its skeleton stands, or not even that. One
 *  deeper in the page is part of it (an example). */
const NOT_HERE =
  '[data-slot="page-body"]:is(:empty, :has(> [data-slot="page-skeleton"]))'
/** A list that asks for its rows; one shown as an example may do so for good. */
const ASKING = ':is(table, ul)[aria-busy="true"]:not([data-slot="example"] *)'
/** When #main was last scrolled by anything but this file and the pager. */
let movedAt = -1000
/** The way back under way (Back, Forward, a back link): its page and place. */
let asked: { url: string; top: number; row?: RowPlace } | null = null
/** The next opening is that of the back link just pressed. */
let byBackLink = false
/** The page on screen is being put at its place. */
let restoring: { top: number; stop: () => void } | null = null

/**
 * Clears in-memory and sessionStorage scroll positions and cancels any
 * pending debounced write so unmounting after lock/reset cannot repopulate
 * `sessionStorage` with stale URLs.
 */
export function clearScrollMemory(): void {
  positions = {}
  rowPlaces.clear()
  positionsLoaded = false
  asked = null
  restoring?.stop()
  scrollDirty = false
  if (typeof window !== "undefined") {
    if (scrollSaveTimer) {
      window.clearTimeout(scrollSaveTimer)
      scrollSaveTimer = 0
    }
    try {
      window.sessionStorage.removeItem(SCROLL_KEY)
      window.sessionStorage.removeItem(BACK_KEY)
    } catch {
      // Ignore storage restrictions.
    }
  }
}

/** The next page is opened by a way back, at the place where it was left. */
const askRestore = (href: string) => {
  loadPositions()
  const url = pageUrl(href)
  asked = { url, top: positions[url] ?? 0, row: rowPlaces.get(url) }
  byBackLink = true
}

/**
 * Whether the page at `pathname` is about to be put at its place:
 * `ShellScrollReset` then leaves it alone.
 */
export function hasPendingScrollRestore(pathname: string): boolean {
  return !!asked?.top && asked.url.split(/[?#]/)[0] === normalizePath(pathname)
}

function loadPositions() {
  if (positionsLoaded || typeof window === "undefined") return
  positionsLoaded = true
  try {
    const raw = window.sessionStorage.getItem(SCROLL_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === "object")
      positions = parsed as Record<string, number>
  } catch {
    positions = {}
  }
}

function savePositions() {
  try {
    const keys = Object.keys(positions)
    // Keep it small: the last 60 places, each under its two names.
    if (keys.length > 120)
      for (const k of keys.slice(0, keys.length - 120)) {
        delete positions[k]
        rowPlaces.delete(k)
      }
    window.sessionStorage.setItem(SCROLL_KEY, JSON.stringify(positions))
  } catch {
    // storage off: memory for this page load only
  }
}

/** Normalized app-relative path and search, the search always encoded the same way. */
function pageUrl(href: string, stripBase = false) {
  const { pathname, searchParams } = new URL(href, window.location.href)
  const cleanPath = normalizePath(
    stripBase ? stripBasePath(pathname, knownBasePath) : pathname
  )
  const search = searchParams.toString()
  return search ? `${cleanPath}?${search}` : cleanPath
}
const currentUrl = () => pageUrl(window.location.href, true)

/** The history entry the tab is on. A browser that doesn't say has one place per URL. */
function entryKey() {
  const { navigation } = window as {
    navigation?: { currentEntry: { key: string } | null }
  }
  return navigation?.currentEntry?.key ?? pageUrl(window.location.href)
}

function flushPositions() {
  window.clearTimeout(scrollSaveTimer)
  scrollSaveTimer = 0
  if (!scrollDirty) return
  scrollDirty = false
  savePositions()
}

/** Writes down where the page on screen stands. For what scrolls #main on
 *  purpose while the rows change (the pager): the page then stays there. */
export function keepPlace(top: number) {
  if (!here) return
  loadPositions()
  // A #hash link or a leave guard's spare entry: a new entry, the same page.
  // One with a place of its own is being gone back to, and Next will say so.
  if (currentUrl() === here.url && !(entryKey() in positions)) {
    here.key = entryKey()
    here.hash = window.location.hash
  }
  for (const name of [here.url, here.key]) {
    // The latest is last: savePositions drops from the front.
    delete positions[name]
    positions[name] = top
  }
  scrollDirty = true
  window.clearTimeout(scrollSaveTimer)
  scrollSaveTimer = window.setTimeout(flushPositions, SCROLL_SAVE_DEBOUNCE_MS)
}

/** The page on screen is about to be left for `href`: its place, unless it never
 *  got there. */
function keepPlaceNow(href: string) {
  const main = document.getElementById("main")
  if (!main || !here || restoring || main.querySelector(NOT_HERE)) return
  keepPlace(main.scrollTop)
  const [path] = pageUrl(href, true).split("?")
  const row = rowPlaceOf(main, rowLinkTo(main, path))
  rowPlaces.set(here.url, row).set(here.key, row)
}

/** The row of a list that opens the page at `path`. */
const rowLinkTo = (main: HTMLElement, path: string) =>
  Array.from(main.querySelectorAll<HTMLAnchorElement>("a[data-row-link]")).find(
    (a) =>
      pageUrl(a.href, true).split("?")[0] === path &&
      // A list may draw a row twice (table and phone cards): the shown one.
      a.getClientRects().length > 0
  )

// From here on, not from the recorder's first effect: that one can come alive
// after the page's links.
if (typeof window !== "undefined") {
  // Next says how a page is opened before it draws it, whichever shell is mounted.
  onPageOpening((href, how) => {
    if (how !== "traverse") {
      if (!byBackLink) asked = null
      byBackLink = false
      // Filters change the address and not the place: note it under the new one.
      keepPlaceNow(href)
      return
    }
    const url = pageUrl(href, true)
    if (url !== here?.url) {
      keepPlaceNow(href)
      loadPositions()
      const name = entryKey() in positions ? entryKey() : url
      asked = { url, top: positions[name] ?? 0, row: rowPlaces.get(name) }
      return
    }
    // The page is here already: only Back over a #hash link moves it.
    asked = null
    const { hash } = window.location
    if (hash === here.hash) return
    const top = positions[entryKey()] ?? positions[url] ?? 0
    here = { ...here, key: entryKey(), hash }
    document.getElementById("main")?.scrollTo({ top })
    keepPlace(top)
  })
  // Captured on the document: scroll events don't bubble, and each shell has
  // a #main of its own.
  document.addEventListener(
    "scroll",
    ({ target }) => {
      const main = document.getElementById("main")
      if (!main || target !== main) return
      const top = main.scrollTop
      if (here && Math.abs(top - positions[here.key]) > 1)
        movedAt = performance.now()
      if (!restoring) keepPlace(top)
    },
    { passive: true, capture: true }
  )
  window.addEventListener("pagehide", () => {
    flushPositions()
    const back =
      asked ?? (restoring && here && { url: here.url, top: restoring.top })
    if (!back) return
    // Still on the way back: Next loads that page as a new document. Only the
    // document that began before this moment takes it (placeOnLoad).
    const mark = {
      url: pageUrl(knownBasePath + back.url),
      top: back.top,
      at: performance.timeOrigin + performance.now(),
    }
    try {
      window.sessionStorage.setItem(BACK_KEY, JSON.stringify(mark))
    } catch {
      // Storage off: that page starts at its top.
    }
  })
}

/** Puts #main at its place and holds it there until the page has settled; the
 *  row link of the page left (`from`) gets the focus. */
function restoreScroll(
  { top: pixel, row: rowPlace }: { top: number; row?: RowPlace },
  from: string | null
) {
  const main = document.getElementById("main")
  if (!main) return
  let placed = false
  let width = main.clientWidth
  let timer = 0
  let wait = 0

  const reader = new AbortController()
  const stop = () => {
    reader.abort()
    window.clearTimeout(timer)
    rows.disconnect()
    sizes.disconnect()
    main.style.overflowAnchor = ""
    if (restoring?.stop === stop) restoring = null
  }
  /** Ends it after `ms` without a change of that answer; 0 is never. */
  const stopIn = (ms: number) => {
    if (ms === wait) return
    wait = ms
    window.clearTimeout(timer)
    if (ms) timer = window.setTimeout(stop, ms)
  }

  const attempt = () => {
    // However long that takes.
    if (main.querySelector(NOT_HERE)) return stopIn(0)
    const top = (rowPlace && scrollToRow(main, rowPlace)) ?? pixel
    if (restoring && restoring.top !== top) {
      restoring.top = top
      keepPlace(top)
    }
    // A list that got shorter ends at its foot; one still growing goes on.
    placed ||= main.scrollHeight - main.clientHeight + 1 >= top
    main.scrollTo({ top })
    if (main.querySelector(ASKING)) return stopIn(0)
    // Back on the list: the row you left gets focus (keyboard users carry on there).
    const row = from && rowLinkTo(main, from)
    const active = document.activeElement
    // The shell put focus on the h1 meanwhile; the row wins, unless the
    // reader has moved it somewhere else.
    if (
      row &&
      (!active ||
        active === document.body ||
        active === main ||
        active.tagName === "H1")
    )
      row.focus({ preventScroll: true })
    // Rows without the one you left: another page of the list, or the one that
    // was open first and its own page is about to be fetched. That shows soon.
    const done = placed && (!from || !!main.querySelector("a[data-row-link]"))
    stopIn(done ? SETTLED_MS : GIVE_UP_MS)
  }

  const rows = new MutationObserver(attempt)
  // Called before the paint: a page that got wider never shows another place.
  const sizes = new ResizeObserver(() => {
    if (main.clientWidth !== width) {
      width = main.clientWidth
      wait = -1
    }
    attempt()
  })
  restoring?.stop()
  restoring = { top: pixel, stop }
  // The browser holds what is in view when a width changes: another place, and
  // Safari goes there a frame after `sizes` has put this one back.
  main.style.overflowAnchor = "none"
  // The reader scrolling, pressing or typing meanwhile wins.
  const once = { passive: true, once: true, signal: reader.signal }
  main.addEventListener("wheel", stop, once)
  main.addEventListener("touchstart", stop, once)
  window.addEventListener("pointerdown", stop, once)
  window.addEventListener("keydown", stop, once)
  rows.observe(main, {
    childList: true,
    subtree: true,
    attributeFilter: ["aria-busy"],
  })
  sizes.observe(main)
  if (main.firstElementChild) sizes.observe(main.firstElementChild)
  attempt()
}

/** A page is on screen: before its first paint, at its place or as it stands. */
function arrive(url: string, pathname: string) {
  // Later the address can be ahead of the page.
  if (!here) knownBasePath = detectBasePath(window.location.pathname, pathname)
  const arrived = pageUrl(url)
  // Told twice: by the shell and by the recorder, or by React in development.
  if (here?.url === arrived && !asked) return
  const path = normalizePath(pathname)
  const from = here && here.path !== path ? here.path : null
  let back = asked
  if (!here && !back) {
    const top = placeOnLoad(SCROLL_KEY)
    back = top === null ? null : { url: arrived, top }
    // From here on the place is this file's.
    document.documentElement.dataset.placeTaken = ""
  }
  restoring?.stop()
  // Back pressed again before this page arrived: the next one restores.
  const passing = arrived !== currentUrl()
  here = {
    url: arrived,
    path,
    key: passing ? arrived : entryKey(),
    hash: window.location.hash,
  }
  if (passing) return
  asked = null
  if (back?.url === arrived) {
    keepPlace(back.top)
    restoreScroll(back, from)
  } else keepPlace(document.getElementById("main")?.scrollTop ?? 0)
}

/**
 * The page the shell shows. The recorder waits in a Suspense boundary and can
 * come alive a second after the page's links; the shell is alive with them. The
 * recorder adds what the shell can't see: another search on the same page.
 */
export function arriveWithShell(pathname: string) {
  const url = pathname + window.location.search
  if (!here) {
    arrive(url, pathname)
    // Left before the recorder is alive, it is still what "Back to ..." means.
    recordTrailVisit(pathname, url)
    retitleTrail(pathname)
    return
  }
  // The address is ahead when another way back was taken: the recorder knows more.
  if (pageUrl(url) === currentUrl()) arrive(url, pathname)
}

function useScrollMemory(url: string, pathname: string) {
  // New rows in a list: while they are swapped the page is short for a
  // moment. Safari lays it out then (container queries), Chrome when the
  // focused row is among them, and #main loses its place. Put back before the
  // next paint, unless the reader is on the way.
  useEffect(() => {
    const rows = new MutationObserver((records) => {
      const main = document.getElementById("main")
      if (!main || !here) return
      if (performance.now() - movedAt < 150) return
      const swapped = records.some(
        ({ target, removedNodes }) =>
          removedNodes.length > 0 &&
          target instanceof Element &&
          target.matches(ROWS)
      )
      const top = positions[here.key]
      if (swapped && main.scrollTop < top) main.scrollTo({ top })
    })
    rows.observe(document.getElementById("main") ?? document.body, {
      childList: true,
      subtree: true,
    })
    return () => {
      rows.disconnect()
      flushPositions()
    }
  }, [])
  useIsomorphicLayoutEffect(() => arrive(url, pathname), [url, pathname])
}

/** Mount once inside the shell: records every in-app page this tab visits. */
export function NavTrailRecorder() {
  const pathname = usePathname()
  const router = useRouter()
  const search = useSearchParams().toString()
  const firstPath = useRef(true)
  const routerRef = useRef(router)
  const wroteSinceNav = useRef(false)
  useEffect(() => {
    routerRef.current = router
  }, [router])
  useEffect(
    () =>
      onApiWrite(() => {
        wroteSinceNav.current = true
      }),
    []
  )
  useScrollMemory(search ? `${pathname}?${search}` : pathname, pathname)
  useEffect(() => {
    if (firstPath.current) {
      firstPath.current = false
      return
    }
    toastsOnPageChange()
    if (wroteSinceNav.current) {
      wroteSinceNav.current = false
      // The router knows a list by the address it was opened with, not by the
      // page or filter written into it since. Refreshed like that, the server's
      // answer is for another page than the router's, and Next loads the
      // document anew. Told of the address first, it stays.
      const { search, hash } = window.location
      if (search)
        routerRef.current.replace(pathname + search + hash, { scroll: false })
      routerRef.current.refresh?.()
    }
  }, [pathname])
  useEffect(() => {
    const url = search ? `${pathname}?${search}` : pathname
    recordTrailVisit(pathname, url)
    retitleTrail(pathname)
    // The title lands with the page's metadata, a moment after the URL:
    // watch <title> (and <head> in case Next replaces the <title> element).
    if (typeof MutationObserver === "undefined") return
    let titleObserver: MutationObserver | null = null
    let observedTitle: HTMLTitleElement | null = null
    const attachTitle = () => {
      const el = document.head?.querySelector("title") ?? null
      if (el === observedTitle) return
      titleObserver?.disconnect()
      observedTitle = el
      if (el) {
        titleObserver = new MutationObserver(() => retitleTrail(pathname))
        titleObserver.observe(el, {
          childList: true,
          characterData: true,
          subtree: true,
        })
      }
    }
    attachTitle()
    const headObserver = document.head
      ? new MutationObserver(() => {
          attachTitle()
          retitleTrail(pathname)
        })
      : null
    if (headObserver && document.head) {
      headObserver.observe(document.head, { childList: true })
    }
    return () => {
      titleObserver?.disconnect()
      headObserver?.disconnect()
    }
  }, [pathname, search])
  return null
}

/** The page a way back leads to, from the pages visited before this one. */
function wayBack(
  before: readonly TrailEntry[],
  fallback: { href: string; label: string }
) {
  // A create form is never a way back: after "Create" the form is gone
  // (the new page replaced it), so skip `/new` pages for the one before.
  const prev = before.findLast((e) => !/\/new\/?$/.test(e.path))
  if (!prev) return fallback
  const isFallback =
    normalizePath(prev.path) === normalizePath(fallback.href.split(/[?#]/)[0])
  return {
    href: prev.url,
    label: isFallback ? fallback.label : trailLabel(prev),
  }
}

/**
 * Where the page's own back link leads (`PageHeader` `back` is `fallback`):
 * the previous page of this tab's trail with its filters, or `fallback`.
 *
 * `leave()` goes there after this page's record was deleted: the list comes
 * back as it was left, and neither the page nor its Edit form stays in the
 * history. Never build that address in a screen.
 *
 *   const LIST = { href: "/invoices", label: "Invoices" }
 *   const back = useWayBack(LIST)
 *   <PageHeader back={LIST} ... />
 *   onConfirm={async () => { await api.remove(id); back.leave() }}
 */
export function useWayBack(fallback: { href: string; label: string }): {
  href: string
  label: string
  leave: () => void
} {
  const pathname = usePathname()
  const router = useRouter()
  const entries = useSyncExternalStore(
    subscribeTrail,
    getTrailSnapshot,
    getServerTrailSnapshot
  )
  const here = normalizePath(pathname)
  // Right after a client navigation the recorder hasn't run yet: the top
  // is still the page we came from.
  const top = entries[entries.length - 1]
  const before =
    top && normalizePath(top.path) === here ? entries.slice(0, -1) : entries
  return {
    ...wayBack(before, fallback),
    leave: () => {
      const { href } = wayBack(
        before.filter((e) => {
          const path = normalizePath(e.path)
          return path !== here && !path.startsWith(`${here}/`)
        }),
        fallback
      )
      askRestore(href)
      router.refresh()
      router.replace(href, { scroll: false })
    },
  }
}

/**
 * "‹ <where you came from>": the previous page of this tab's trail when
 * there is one (with its filters), else `fallback` (the parent list). A
 * quiet link: muted, darker on hover; its name is "Back to ...".
 */
export function BackButton({
  fallback,
}: {
  fallback: { href: string; label: string }
}) {
  const target = useWayBack(fallback)
  return (
    // A quiet way back (docs/DESIGN_GUIDELINES.md §7): plain muted text with a chevron, the
    // one text link in the kit; it darkens on hover.
    // eslint-disable-next-line no-restricted-syntax -- the back link is the documented exception to "no clickable text"
    <Link
      href={target.href}
      scroll={false}
      aria-label={`Back to ${target.label}`}
      title={`Back to ${target.label}`}
      // A way back: the list returns at the place you left it.
      onNavigate={() => askRestore(target.href)}
      className="-ml-1 inline-flex w-fit max-w-full min-w-0 items-center gap-0.5 rounded-md px-1 text-sm text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo"
    >
      <ChevronLeftIcon className="-ml-1 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{target.label}</span>
    </Link>
  )
}

/**
 * The pages this tab visited, oldest first (`{ path, url, title }`), for
 * the command palette's "Recent". Empty on the server and on a first load.
 */
export function useTrailEntries(): readonly TrailEntry[] {
  return useSyncExternalStore(
    subscribeTrail,
    getTrailSnapshot,
    getServerTrailSnapshot
  )
}
