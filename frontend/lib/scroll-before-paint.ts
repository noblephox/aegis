/**
 * A page that is loaded as a new document (Back from another site, a sign-in
 * page, or a page Next could not fetch) is first painted where it was left. The
 * browser brings back only the window, and the shell scrolls #main. When and
 * under which names a place is written: `components/kit/nav-trail.tsx`.
 *
 * Both functions also run in the page before React, as text: each must stand
 * alone, with no imports, no module-level names, nothing but the DOM.
 */

/** The place this document opens at, or null when no way back led to it. */
export function placeOnLoad(storageKey: string): number | null {
  // The reader has moved on since, or the shell has it already.
  if ("placeTaken" in document.documentElement.dataset) return null
  const { navigation } = window as {
    navigation?: { currentEntry: { key: string } | null }
  }
  const path = location.pathname.replace(/\/+$/, "") || "/"
  const search = new URLSearchParams(location.search).toString()
  const url = search ? `${path}?${search}` : path
  try {
    // Left by the document before this one, while it was still on the way back:
    // that one ended after this one had begun.
    const mark = JSON.parse(sessionStorage.getItem(`${storageKey}:back`) ?? "0")
    if (mark?.url === url && performance.timeOrigin <= mark.at) return mark.top
    const [load] = performance.getEntriesByType("navigation")
    if ((load as PerformanceNavigationTiming).type !== "back_forward")
      return null
    const places = JSON.parse(sessionStorage.getItem(storageKey) ?? "{}")
    return places[navigation?.currentEntry?.key ?? url] ?? null
  } catch {
    // Storage off: the page starts at its top.
    return null
  }
}

function scrollBeforePaint(top: number | null) {
  if (!top) return
  let loaded = false
  const pass = () => {
    const main = document.getElementById("main")
    // The page's own loading version; one deeper in it is an example.
    const loading = '[data-slot="page-body"] > [data-slot="page-skeleton"]'
    if (!main || main.querySelector(loading)) return
    // A list that got shorter, once all of it is in, ends at its foot.
    if (main.scrollHeight - main.clientHeight < top && !loaded) return
    main.scrollTop = top
    placed.abort()
    // Fonts come in later and change the heights over the place: app/kit.css
    // keeps the browser from following them until the reader or the shell takes it.
    document.documentElement.dataset.placeHeld = ""
  }
  const placed = new AbortController()
  // Mutation callbacks run before the next paint.
  const watcher = new MutationObserver(pass)
  watcher.observe(document.documentElement, { childList: true, subtree: true })
  placed.signal.addEventListener("abort", () => watcher.disconnect())
  const onLoad = () => {
    loaded = true
    pass()
  }
  window.addEventListener("load", onLoad, { signal: placed.signal })
  // The reader scrolling, pressing or typing meanwhile wins, here and in the shell.
  const taken = () => {
    document.documentElement.dataset.placeTaken = ""
    placed.abort()
  }
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
    window.addEventListener(type, taken, { once: true, passive: true })
}

/** The inline script for the root layout (give it the request's CSP nonce). */
export function scrollBeforePaintScript(storageKey: string): string {
  return `(${scrollBeforePaint.toString()})((${placeOnLoad.toString()})(${JSON.stringify(storageKey)}))`
}
