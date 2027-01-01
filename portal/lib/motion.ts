/**
 * The kit's speeds (ms) and its curves, for code that cannot read the custom
 * properties: timers that wait for an exit, charts, `element.animate`. The
 * same numbers as `--transition-duration-*` and `--ease-*` in app/kit.css
 * (tests/motion-tokens.test.ts).
 */
export const DURATION = {
  /** A popup, a tab's label, what leaves. */
  quick: 100,
  /** Hover, fields, dialogs, bars, a loading page. */
  base: 150,
  /** What folds, the sidebar, toasts, a page replacing its loading page. */
  fold: 200,
  /** Drawers and sheets, with their shade. */
  drawer: 250,
  /** A bar moving to a new value. */
  value: 300,
  /** A chart drawing itself. */
  chart: 400,
} as const

export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)"
/** Starts softer: what slides a way you can follow. */
export const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)"

/**
 * Runs once a motion of `ms` that this commit starts has ended. The clock
 * starts with the second frame: the first one can take long (a table laid out
 * with its new column), and the browser starts the motion after it. Counted
 * from the commit, the end cut the motion short. Returns a cancel.
 */
export function afterMotion(ms: number, run: () => void): () => void {
  if (ms <= 0) {
    const now = window.setTimeout(run, 0)
    return () => window.clearTimeout(now)
  }
  let timer = 0
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      timer = window.setTimeout(run, ms)
    })
  })
  return () => {
    cancelAnimationFrame(frame)
    window.clearTimeout(timer)
  }
}

/**
 * `element.animate` for what makes room as a row comes or goes: from `from` to
 * where the element now stands. It holds still until the first frame is drawn,
 * as that one can take long and would eat the motion. Nothing under reduced
 * motion.
 */
export function slideFrom(element: Element | null | undefined, from: Keyframe) {
  if (!element?.animate) return
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
  const motion = element.animate([from, {}], {
    duration: DURATION.fold,
    easing: EASE_DRAWER,
  })
  motion.pause()
  requestAnimationFrame(() => requestAnimationFrame(() => motion.play()))
}
