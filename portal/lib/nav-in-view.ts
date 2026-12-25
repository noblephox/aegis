/**
 * Brings the current item of a long sidebar into view: near the middle, at
 * once, and only when it is outside. Sets the list's own `scrollTop` and
 * nothing else (`scrollIntoView` would scroll the boxes around it too).
 *
 * It is used twice: by `ShellNav`, and by the first-paint script below, which
 * runs before React does. So it must stand alone: no imports, no module-level
 * names, nothing but the DOM.
 */
export function showCurrentNavItem(list: HTMLElement): void {
  const item = list.querySelector<HTMLElement>('[aria-current="page"]')
  if (!item) return
  const box = list.getBoundingClientRect()
  const at = item.getBoundingClientRect()
  if (!box.height || !at.height) return
  const middle = at.top + at.height / 2
  if (middle >= box.top && middle <= box.bottom) return
  list.scrollTop += middle - (box.top + box.height / 2)
}

/**
 * Runs in the page before React: the server-rendered sidebar is first painted
 * where `ShellNav` would scroll it. It sets no attribute, so hydration finds
 * the markup it expects.
 */
function showCurrentNavItemBeforePaint(show: typeof showCurrentNavItem) {
  let loaded = false
  // Once only: from then on the list is the reader's to scroll.
  let done = false
  const pass = () => {
    if (done) return
    const list = document.querySelector<HTMLElement>(
      '[data-slot="sidebar-content"]'
    )
    if (!list) {
      if (loaded) watcher.disconnect()
      return
    }
    // Complete once something follows it, or a long list is still cut short.
    let end: Element | null = list
    while (end && !end.nextElementSibling) end = end.parentElement
    // Not laid out: a phone (its sheet is ShellNav's), React's hidden
    // streaming holder, or the stylesheet is not in.
    if (
      (!end && !loaded) ||
      !list.getBoundingClientRect().height ||
      getComputedStyle(list).overflowY === "visible"
    )
      return
    show(list)
    done = true
    watcher.disconnect()
  }
  // Mutation callbacks run before the next paint.
  const watcher = new MutationObserver(pass)
  watcher.observe(document.documentElement, { childList: true, subtree: true })
  pass()
  window.addEventListener("load", () => {
    loaded = true
    pass()
  })
}

/** The inline script for the root layout (give it the request's CSP nonce). */
export function navInViewBeforePaintScript(): string {
  return `(${showCurrentNavItemBeforePaint.toString()})(${showCurrentNavItem.toString()})`
}
