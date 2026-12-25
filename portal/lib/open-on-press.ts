import type { PointerEvent } from "react"
import { flushSync } from "react-dom"

/**
 * `onPointerDown` of a link in the side menu: a mouse opens the page as its
 * button goes down, not when it comes up, so the menu answers at once.
 *
 * It clicks the link itself, so all that listens to a click (Next's link, a
 * project's own `onClick`, the leave guards, scroll memory) works unchanged.
 * Left to the real click: a finger and a pen (they may be about to scroll),
 * the keyboard, screen readers, other buttons, modifier keys, links to a new
 * tab, downloads, and whatever is not a link. `event.preventDefault()` in a
 * project's own `onPointerDown` leaves it to the click, too.
 */
export function openOnPress(event: PointerEvent<HTMLElement>) {
  const link = event.currentTarget
  if (
    event.defaultPrevented ||
    event.pointerType !== "mouse" ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(link instanceof HTMLAnchorElement) ||
    !link.href ||
    link.hasAttribute("download") ||
    (link.target && link.target !== "_self") ||
    link.getAttribute("aria-disabled") === "true"
  )
    return

  // A field takes in what was typed as it is left, and that is before the click.
  const field = document.activeElement
  if (field instanceof HTMLElement) flushSync(() => field.blur())
  link.click()

  // The rest of this press does nothing: no focus on, or dragging of, what is
  // there by now (a leave dialog), and no second click. A button let go
  // outside the window sends no click, so the next press or key ends it, too.
  const rest = new AbortController()
  const until = { capture: true, signal: rest.signal }
  window.addEventListener("mousedown", (down) => down.preventDefault(), {
    ...until,
    once: true,
  })
  window.addEventListener(
    "click",
    (click) => {
      // One from the keyboard or a script is not this press.
      if (!click.detail) return
      click.preventDefault()
      click.stopImmediatePropagation()
      rest.abort()
    },
    until
  )
  for (const type of ["pointerdown", "keydown"])
    window.addEventListener(type, () => rest.abort(), until)
}
