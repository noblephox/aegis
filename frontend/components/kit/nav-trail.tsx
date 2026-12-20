"use client"

import { useEffect, useRef, useSyncExternalStore } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ChevronLeftIcon } from "lucide-react"

import { toastsOnPageChange } from "@/components/ui/toast"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { onApiWrite } from "@/lib/api"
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
import {
  ashyStorageKey,
  detectBasePath,
  normalizePath,
  stripBasePath,
} from "@/lib/utils"

export { syncTrailUrl, trailLabel, type TrailEntry }

/*
 * Scroll memory: the page scroller is #main, not the window, so
 * Next's own scroll restoration does nothing and every return to a long list
 * landed at the top. Each URL's #main.scrollTop is kept (sessionStorage);
 * coming back to it (browser Back / Forward, or BackButton) restores it once
 * the list has rendered tall enough, and focuses the row link of the page
 * you left. Any other navigation starts at the top (ShellScrollReset).
 */
const SCROLL_KEY = ashyStorageKey("scroll")
const SCROLL_SAVE_DEBOUNCE_MS = 150
let positions: Record<string, number> = {}
let positionsLoaded = false
let knownBasePath = ""
/**
 * The way back last taken (popstate, a BackButton click): the page it leads
 * to and where that page was left. Kept per page, so one that never arrives
 * can't scroll some other page opened afterwards.
 */
let asked: { url: string; top: number; at: number } | null = null
const askRestore = (href: string, stripBase = false) => {
  loadPositions()
  const url = pageUrl(href, stripBase)
  asked = { url, top: positions[url] ?? 0, at: Date.now() }
}

/**
 * Whether a Back/Forward scroll restoration is pending for `pathname`.
 * `ShellScrollReset` checks this so it skips resetting `scrollTop = 0` on
 * the frame before `NavTrailRecorder` restores the saved offset.
 */
export function hasPendingScrollRestore(pathname: string): boolean {
  if (!asked || Date.now() - asked.at > 10_000) return false
  const askedPath = asked.url.split(/[?#]/)[0]
  return asked.top > 0 && askedPath === normalizePath(pathname)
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
    // Keep it small: the last 60 URLs.
    if (keys.length > 60)
      for (const k of keys.slice(0, keys.length - 60)) delete positions[k]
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

/** Scrolls #main to `target` once the page is tall enough, and focuses the
 *  row link of the page left (`from`). Returns what stops it. */
function restoreScroll(target: number, from: string | null) {
  const main = document.getElementById("main")
  if (!main) return () => {}
  let finished = false
  let scrolled = false
  let observer: MutationObserver | null = null
  let resizeObserver: ResizeObserver | null = null
  let deadline = 0
  let missingRowTimer = 0

  function finish() {
    if (finished) return
    finished = true
    observer?.disconnect()
    resizeObserver?.disconnect()
    window.clearTimeout(deadline)
    window.clearTimeout(missingRowTimer)
    main?.removeEventListener("wheel", stop)
    main?.removeEventListener("touchstart", stop)
    window.removeEventListener("keydown", stop)
  }

  const stop = () => {
    finish()
  }
  // The reader scrolling meanwhile wins.
  main.addEventListener("wheel", stop, { passive: true, once: true })
  main.addEventListener("touchstart", stop, { passive: true, once: true })
  window.addEventListener("keydown", stop, { once: true })

  // Back on the list: the row you left gets focus (keyboard users carry
  // on there). The list may still be its loading skeleton when the
  // position is reached (a 0 scroll is reached at once), so keep looking
  // for the row until the page has rows, and only then give up.
  const rowLeft = () =>
    Array.from(
      main.querySelectorAll<HTMLAnchorElement>("a[data-row-link]")
    ).find(
      (a) =>
        normalizePath(
          stripBasePath(
            new URL(a.href, window.location.href).pathname,
            knownBasePath
          )
        ) === (from ? normalizePath(from) : null) &&
        // A list may draw a row twice (table and phone cards): the shown one.
        a.getClientRects().length > 0
    )
  const hasRows = () => !!main.querySelector("a[data-row-link]")
  const hasSkeleton = () => !!main.querySelector('[data-slot="page-skeleton"]')

  const attempt = () => {
    if (finished) return
    if (hasSkeleton()) return
    if (!scrolled) {
      if (main.scrollHeight - main.clientHeight + 1 < target) return
      main.scrollTo({ top: target })
      scrolled = true
    }
    if (!from) {
      finish()
      return
    }
    const row = rowLeft()
    if (row) {
      // The shell put focus on the h1 meanwhile; the row wins, unless
      // the reader has moved it somewhere else.
      const active = document.activeElement
      if (
        !active ||
        active === document.body ||
        active === main ||
        active.tagName === "H1"
      )
        row.focus({ preventScroll: true })
      finish()
      return
    }
    // Rows are there but not this one (another page of the list): allow a
    // brief moment for responsive layout, then give up.
    if (hasRows() && !missingRowTimer) {
      missingRowTimer = window.setTimeout(finish, 200)
    }
  }

  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(attempt)
    observer.observe(main, { childList: true, subtree: true })
  }
  let resizeRaf = 0
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(attempt)
    })
    resizeObserver.observe(main)
  }
  deadline = window.setTimeout(finish, 10_000)
  attempt()

  return () => {
    cancelAnimationFrame(resizeRaf)
    finish()
  }
}

function useScrollMemory(url: string, pathname: string) {
  const arrival = useRef<{ from: string | null; path: string; at: number }>({
    from: null,
    path: "",
    at: -1,
  })
  const stopRestore = useRef<() => void>(() => {})
  const restoreIfAsked = useRef<() => void>(() => {})
  // Record #main's position for the current URL (debounced writes to storage).
  useEffect(() => {
    loadPositions()
    let frame = 0
    let saveTimer = 0
    let dirty = false
    const flush = () => {
      if (saveTimer) {
        window.clearTimeout(saveTimer)
        saveTimer = 0
      }
      if (!dirty) return
      dirty = false
      savePositions()
    }
    const scheduleSave = () => {
      dirty = true
      if (saveTimer) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(() => {
        saveTimer = 0
        if (!dirty) return
        dirty = false
        savePositions()
      }, SCROLL_SAVE_DEBOUNCE_MS)
    }
    // Captured on the document: #main may not exist yet when the recorder
    // mounts (it streams in with the shell) and scroll events don't bubble.
    const onScroll = (event: Event) => {
      const main = event.target
      if (!(main instanceof HTMLElement) || main.id !== "main") return
      const url = currentUrl()
      const top = main.scrollTop
      if (frame) window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        frame = 0
        if (currentUrl() !== url) return
        positions[url] = top
        scheduleSave()
      })
    }
    const onPop = (event: PopStateEvent) => {
      askRestore(window.location.href, true)
      // React draws a popstate update at once, so when Next's listener is the
      // earlier one, the page has arrived already, during this very event
      // (capture doesn't help: on window listeners run as registered).
      if (arrival.current.at >= event.timeStamp) restoreIfAsked.current()
    }
    document.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    })
    window.addEventListener("popstate", onPop)
    window.addEventListener("pagehide", flush)
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true })
      window.removeEventListener("popstate", onPop)
      window.removeEventListener("pagehide", flush)
      window.cancelAnimationFrame(frame)
      flush()
    }
  }, [])
  // Arriving: restore before first paint when this is a way back.
  useIsomorphicLayoutEffect(() => {
    knownBasePath = detectBasePath(window.location.pathname, pathname)
    arrival.current = {
      from: arrival.current.path || null,
      path: normalizePath(pathname),
      at: performance.now(),
    }
    restoreIfAsked.current = () => {
      const ask = asked
      // Back pressed again before this page arrived: the next one restores.
      if (!ask || pageUrl(url) !== currentUrl()) return
      asked = null
      // Only the page the way back leads to, right after it was taken. 10s,
      // not less: a slow backend can take seconds to render the list, and the
      // reader scrolling, touching or typing stops the restore anyway.
      if (ask.url !== currentUrl() || Date.now() - ask.at > 10_000) return
      stopRestore.current()
      stopRestore.current = restoreScroll(ask.top, arrival.current.from)
    }
    restoreIfAsked.current()
    return () => stopRestore.current()
  }, [url, pathname])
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
  const pathname = usePathname()
  const entries = useSyncExternalStore(
    subscribeTrail,
    getTrailSnapshot,
    getServerTrailSnapshot
  )
  // Right after a client navigation the recorder hasn't run yet: the top
  // is still the page we came from.
  // A create form is never a way back: after "Create" the form is gone
  // (the new page replaced it), so skip `/new` pages for the one before.
  const normPathname = normalizePath(pathname)
  const back = entries.filter(
    (e, i) =>
      !(i === entries.length - 1 && normalizePath(e.path) === normPathname) &&
      !/\/new\/?$/.test(e.path)
  )
  const prev = back[back.length - 1]
  const fallbackPath = normalizePath(fallback.href.split(/[?#]/)[0])
  const target = !prev
    ? fallback
    : normalizePath(prev.path) === fallbackPath
      ? { href: prev.url, label: fallback.label }
      : { href: prev.url, label: trailLabel(prev) }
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
      onClick={() => askRestore(target.href)}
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
