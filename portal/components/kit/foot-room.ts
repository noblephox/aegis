import { useEffect } from "react"

/**
 * What floats over the foot of the page area: a table's bulk bar and, above it,
 * the message of a refresh that failed (`ErrorState stale`). Toasts stand above
 * both, and the page can be scrolled clear of them (app/kit.css).
 */

export const activeBulkBars = new Map<
  symbol,
  { height: number; inBand: boolean }
>()

/** The message's height with the gap under it, while it is up. */
let stripRoom = 0
/** The same after it went, while the reader is scrolled into that room. */
let keptRoom = 0

/** What gives way; the body says it to everyone else. */
const MAKES_ROOM =
  '[data-slot="main-scroll"], [data-slot="toast-viewport"], [data-slot="error-float"]'

export function syncFootRoom() {
  if (typeof document === "undefined") return
  const mark = (el: Element, name: string, on: boolean) =>
    on ? el.setAttribute(name, "true") : el.removeAttribute(name)
  const size = (el: HTMLElement, name: string, px: number) =>
    px > 0
      ? el.style.setProperty(name, `${px}px`)
      : el.style.removeProperty(name)
  let height = 0
  let inBand = false
  for (const entry of activeBulkBars.values()) {
    height = Math.max(height, entry.height)
    inBand ||= entry.inBand
  }
  for (const el of [
    document.body,
    ...document.querySelectorAll<HTMLElement>(MAKES_ROOM),
  ]) {
    mark(el, "data-has-bulk-bar", activeBulkBars.size > 0)
    mark(el, "data-bulk-bar-in-band", inBand)
    size(el, "--bulk-bar-height", height)
    const strip = el.id === "main" ? Math.max(stripRoom, keptRoom) : stripRoom
    mark(el, "data-has-error-strip", strip > 0)
    size(el, "--error-strip-room", strip)
  }
}

/**
 * Room for the message, `0` once it is gone. A page that is scrolled into that
 * room keeps it until the reader scrolls out of it, so nothing moves.
 */
export function setStripRoom(px: number) {
  keptRoom = px ? 0 : stripRoom
  stripRoom = px
  syncFootRoom()
  const main = document.getElementById("main")
  if (!keptRoom || !main) return
  const letGo = () => {
    const end = main.scrollHeight - main.clientHeight - keptRoom
    if (keptRoom && main.scrollTop > Math.max(0, end) + 1) return
    main.removeEventListener("scroll", letGo)
    if (!keptRoom) return
    keptRoom = 0
    syncFootRoom()
  }
  main.addEventListener("scroll", letGo, { passive: true })
  requestAnimationFrame(letGo)
}

/** The nearest ancestor of `el` that scrolls vertically (else the page). */
function scrollerOf(el: HTMLElement): Element | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    )
      return node
  }
  return document.scrollingElement
}

/**
 * No Tab stop hides under what floats: whatever takes focus behind it (the
 * pager, the last rows) scrolls clear of it, 8px above, and so does what
 * shows the focus when it comes (a field one types in, Next pressed by key). Not a table that focus is handed to: it is a
 * place, not a control, and its foot may be far down.
 */
export function useFocusClearOf(
  ref: React.RefObject<HTMLElement | null>,
  up: boolean
) {
  useEffect(() => {
    if (!up) return
    let frame = 0
    const clear = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return
      if (target.matches("[data-table-home]")) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const bar = ref.current
        if (!bar || bar.contains(target) || !target.isConnected) return
        // A dialog or a popup lies over all of this.
        const shell = bar.closest("[data-slot=sidebar-inset]")
        if (shell && !shell.contains(target)) return
        const b = bar.getBoundingClientRect()
        const r = target.getBoundingClientRect()
        const over = r.bottom - (b.top - 8)
        if (
          over <= 0 ||
          r.top >= b.bottom ||
          r.right <= b.left ||
          r.left >= b.right
        )
          return
        scrollerOf(target)?.scrollBy({ top: over })
      })
    }
    const onFocusIn = (event: FocusEvent) => clear(event.target)
    if (document.activeElement?.matches(":focus-visible"))
      clear(document.activeElement)
    document.addEventListener("focusin", onFocusIn)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", onFocusIn)
    }
  }, [ref, up])
}
