/**
 * A press of the mouse or a finger, from going down to its click. A popup or a
 * field that is left closes or says something as the press goes down; what
 * that moves or takes away has to wait for the click, or the click misses.
 */

/** A finger's click comes a little after it was lifted. */
const CLICK_AFTER_UP_MS = 60

let target: Element | null = null
let waiting: (() => void)[] = []
let timer = 0

function finish() {
  window.clearTimeout(timer)
  const run = waiting
  waiting = []
  for (const fn of run) fn()
}

if (typeof window !== "undefined") {
  const capture = { capture: true, passive: true }
  const end = () => {
    finish()
    target = null
  }
  window.addEventListener(
    "pointerdown",
    (event) => {
      finish()
      target = event.target instanceof Element ? event.target : null
    },
    capture
  )
  // The click has found its button: what waited runs before the button does.
  window.addEventListener(
    "click",
    () => {
      finish()
      timer = window.setTimeout(end)
    },
    capture
  )
  const lifted = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(end, CLICK_AFTER_UP_MS)
  }
  for (const type of ["pointerup", "pointercancel", "dragend"])
    window.addEventListener(type, lifted, capture)
}

/** What is being pressed, until its click is over; `null` for the keyboard. */
export const pressTarget = () => target

/** Runs `fn` as the click arrives; at once when nothing is held down. */
export function afterPress(fn: () => void) {
  if (target) waiting.push(fn)
  else fn()
}
