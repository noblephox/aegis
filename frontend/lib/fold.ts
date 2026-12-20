/**
 * How many items of an `OverflowList` fit, measured on its hidden probe copy.
 *
 * It is used twice: by the component (on every resize), and by the first-paint
 * script below, which runs before React does. So it must stand alone: no
 * imports, no module-level names, nothing but the DOM.
 *
 * `list` is the probe: every item, then the label-shaped "+N more" and the
 * button-shaped one (the fold control looks like what it folds).
 */
export function measureFold(
  host: HTMLElement,
  list: HTMLElement,
  lines: number,
  cap: number,
  n: number
): { fit: number; squeeze: number | null; clickable: boolean } {
  /** Gap between items (`gap-1`), in px. */
  const GAP = 4
  /** Below this a squeezed first chip says nothing: one summary control instead. */
  const MIN_SQUEEZE = 96
  // Sub-pixel widths: measure with rects and keep 1px of slack, or a
  // rounded-down width lets "+N more" wrap onto a line of its own.
  const width = host.getBoundingClientRect().width - 1
  const children = Array.prototype.slice.call(list.children) as HTMLElement[]
  const chips = children.slice(0, -2)
  let clickable = false
  for (let i = 0; i < chips.length; i++)
    if (chips[i].querySelector("a[href], button, [role='button']"))
      clickable = true
  const button = children[children.length - (clickable ? 1 : 2)]
  const w = (el: HTMLElement) => el.getBoundingClientRect().width
  const buttonWidth = w(button)
  const tops: number[] = []
  for (let i = 0; i < chips.length; i++)
    if (tops.indexOf(chips[i].offsetTop) === -1) tops.push(chips[i].offsetTop)
  tops.sort((a, b) => a - b)
  const lineOf = (el: HTMLElement) => tops.indexOf(el.offsetTop)
  let k = -1
  for (let i = 0; i < chips.length; i++)
    if (lineOf(chips[i]) >= lines) {
      k = i
      break
    }
  if (k === -1) k = chips.length
  let fit = Math.min(k, cap)
  if (fit < n) {
    // Room for "+N more" at the end of the last allowed line.
    const room = (count: number) => {
      if (count === 0) return true
      const last = chips[count - 1]
      // The next item started a new line within the limit: the control can
      // go there instead.
      if (lineOf(last) < lines - 1) return true
      return last.offsetLeft + w(last) + GAP + buttonWidth <= width
    }
    while (fit > 0 && !room(fit)) fit--
  }
  let squeeze: number | null = null
  if (fit === 0 && n > 0) {
    // Keep the first item and let it shrink so "+N more" fits beside it;
    // when that leaves it unreadable, show one summary control ("50 tags",
    // same popover) instead of a chip reading "Stre...".
    fit = 1
    const room = Math.floor(width - GAP - buttonWidth)
    if (n > 1 && w(chips[0]) > room) {
      if (room >= MIN_SQUEEZE) squeeze = room
      else fit = 0
    }
  }
  return { fit, squeeze, clickable }
}

/**
 * Runs in the page before React: folds every server-rendered `OverflowList`
 * in the frame it is first painted, so the reader never sees the full list
 * collapse when the scripts arrive. It changes only what the component
 * changes once it has measured (styles, classes and the stand-in control's
 * text), so hydration finds the markup it expects and then takes over.
 */
function foldBeforePaint(measure: typeof measureFold) {
  let stopped = false
  const pass = () => {
    const wraps = document.querySelectorAll<HTMLElement>(
      '[data-slot="overflow-wrap"]:not([data-folded])'
    )
    for (let i = 0; i < wraps.length; i++) {
      const wrap = wraps[i]
      // Still being parsed: its last child is the end mark.
      const end = wrap.lastElementChild
      if (!end || !end.hasAttribute("data-fold-end")) continue
      const probe = wrap.querySelector<HTMLElement>("[data-fold-probe]")
      const list = wrap.querySelector<HTMLElement>(
        '[data-slot="overflow-list"]'
      )
      // Not laid out yet: still in React's hidden streaming holder, or the
      // stylesheet is not in (an unstyled list is not a flex row).
      if (!probe || !list || !wrap.getBoundingClientRect().width) continue
      if (getComputedStyle(list).display !== "flex") continue
      const lines = Number(wrap.getAttribute("data-fold-lines"))
      const cap = Number(wrap.getAttribute("data-fold-cap"))
      const n = Number(wrap.getAttribute("data-fold-n"))
      const noun = wrap.getAttribute("data-fold-noun") || ""
      const fold = measure(wrap, probe, lines, cap, n)
      const items: HTMLElement[] = []
      for (let c = 0; c < list.children.length; c++) {
        const child = list.children[c] as HTMLElement
        if (!child.hasAttribute("data-fold-more")) items.push(child)
      }
      for (let c = 0; c < items.length; c++) {
        if (c >= fold.fit) items[c].style.display = "none"
        if (lines === 1) items[c].classList.add("shrink-0")
      }
      if (fold.squeeze !== null && items[0])
        items[0].style.maxWidth = fold.squeeze + "px"
      list.style.maxHeight = ""
      list.style.overflow = ""
      if (lines === 1) {
        list.classList.remove("flex-wrap")
        list.classList.add("flex-nowrap")
        list.style.overflowX = "clip"
        list.style.setProperty("overflow-clip-margin", "3px")
      }
      const rest = n - fold.fit
      if (rest > 0) {
        // The real control is already there when a `max` folds the list;
        // otherwise the hidden stand-in of the right shape.
        const more =
          list.querySelector<HTMLElement>('[data-fold-more="real"]') ||
          list.querySelector<HTMLElement>(
            '[data-fold-more="' + (fold.clickable ? "button" : "label") + '"]'
          )
        const control = more && more.querySelector("button")
        if (more && control) {
          control.textContent =
            fold.fit === 0
              ? n.toLocaleString("en-US") + " " + noun
              : "+" + rest.toLocaleString("en-US") + " more"
          if (!control.hasAttribute("aria-label") && noun) {
            control.setAttribute(
              "aria-label",
              fold.fit === 0
                ? "Show all " + n.toLocaleString("en-US") + " " + noun
                : "Show all " +
                    n.toLocaleString("en-US") +
                    " " +
                    noun +
                    " (" +
                    rest.toLocaleString("en-US") +
                    " more)"
            )
          }
          more.style.display = ""
        }
      }
      wrap.setAttribute("data-folded", "")
    }
  }
  // Two triggers, both before a paint. Every DOM change: the parser adding
  // rows, and React revealing a streamed part of the page (it does that in an
  // animation frame, so only a mutation callback comes after it). And every
  // frame, for a list that was waiting for the stylesheet.
  const watcher = new MutationObserver(pass)
  watcher.observe(document.documentElement, { childList: true, subtree: true })
  const frame = () => {
    pass()
    if (!stopped) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  window.addEventListener("load", () => {
    pass()
    stopped = true
    watcher.disconnect()
  })
}

/** The inline script for the root layout (give it the request's CSP nonce). */
export function foldBeforePaintScript(): string {
  return `(${foldBeforePaint.toString()})(${measureFold.toString()})`
}
