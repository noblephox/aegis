import { useMemo, type Ref } from "react"

import { documentCameBy } from "@/lib/nav-trail"

/** Looked at once: React may attach a ref more than once. */
const seen = new WeakSet<HTMLInputElement>()
const pressedRadios = new WeakSet<HTMLInputElement>()

/** After Back or a reload the browser may have ticked it; a press leaves focus. */
function isPress(input: HTMLInputElement) {
  const how = documentCameBy()
  return (
    (how !== "back_forward" && how !== "reload") ||
    input === document.activeElement
  )
}

/**
 * Hydration puts a radio back to what was served, so a press before it is read
 * in the first render of the group: `useState(readEarlyRadios)`. Radios
 * without a name stay on together; the last one pressed has the focus.
 */
export function readEarlyRadios() {
  if (typeof document === "undefined") return
  const early = [
    ...document.querySelectorAll<HTMLInputElement>("input[type=radio]"),
  ].filter(
    (input) => input.checked && !input.defaultChecked && !seen.has(input)
  )
  const groupOf = (input: Element) => input.closest("[role=radiogroup]")
  for (const input of early) {
    const alone = !early.some(
      (other) => other !== input && groupOf(other) === groupOf(input)
    )
    if (alone || input === document.activeElement) pressedRadios.add(input)
  }
}

/**
 * A label pressed before hydration turns the hidden input of a switch, a
 * checkbox or a radio, and React does not know. The input goes back to what was
 * served and is pressed again, so the change runs its normal course. After the
 * commit, as `handOver` (lib/early-text.ts).
 */
function replayEarlyPress(input: HTMLInputElement) {
  if (seen.has(input)) return
  seen.add(input)
  const served = input.defaultChecked
  const turned = input.checked !== served
  if (!turned && !pressedRadios.has(input)) return
  const press = isPress(input)
  queueMicrotask(() => {
    input.checked = served
    if (press && (input.type !== "radio" || pressedRadios.has(input)))
      input.click()
  })
}

function earlyPressRef(given?: Ref<HTMLInputElement>) {
  return (input: HTMLInputElement | null) => {
    if (input) replayEarlyPress(input)
    if (typeof given === "function") return given(input)
    if (given) given.current = input
  }
}

/** The `inputRef` of such a control; `given` is the caller's own. */
export function useEarlyPress(given?: Ref<HTMLInputElement>) {
  return useMemo(() => earlyPressRef(given), [given])
}
