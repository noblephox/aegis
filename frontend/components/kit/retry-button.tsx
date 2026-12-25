"use client"

import { useRef } from "react"
import { RefreshCwIcon } from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { usePendingPhase } from "@/hooks/use-pending-phase"

/**
 * The Retry of an `ErrorState`. A press spins at once; a request that something
 * else started (`retrying`: a filter changed under the error) only past 150ms.
 */
export function RetryButton({
  retrying,
  onRetry,
}: {
  /** The request is running, as the hook says it: the wait is this button's. */
  retrying: boolean
  onRetry: () => Promise<unknown> | void
}) {
  const slow = usePendingPhase(retrying, { delayMs: 150, minVisibleMs: 0 }).show
  return (
    <ActionButton
      variant="outline"
      icon={<RefreshCwIcon />}
      busy={slow}
      onAction={onRetry}
    >
      Retry
    </ActionButton>
  )
}

/** What an error stands in: focus does not leave it for a table elsewhere. */
const PLACE = "[data-slot=card], [role=dialog], [role=alertdialog]"

/** Shown and real: not the still copy of a loading page (PageFrame). */
const shown = (el: HTMLElement) =>
  el.getClientRects().length > 0 && !el.closest("[inert], [aria-hidden=true]")

/** Where the answer is: the table that came or stands beside the error, else the
 *  card or dialog it was in, else the page's title. */
function answerIn(around: readonly HTMLElement[]): HTMLElement | null {
  for (const el of around) {
    if (!el.isConnected) continue
    const table = Array.from(
      el.querySelectorAll<HTMLElement>("[data-table-home]")
    ).find(shown)
    if (table) return table
    if (el.matches(PLACE)) {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1")
      return el
    }
  }
  return (
    Array.from(document.querySelectorAll<HTMLElement>("#main h1")).find(
      shown
    ) ?? null
  )
}

/** Longer than any answer the reader still waits for. */
const HAND_ON_MS = 30_000
/** A page may be drawn once more just after it came. */
const SETTLED_MS = 1_000

let stopHandingOn: (() => void) | null = null

/**
 * Focus left with an error: it goes to the answer, now or when that comes. A
 * whole page that failed (error.tsx) is taken away first and drawn again, over
 * its skeleton or as the same error, whose Retry then takes the focus itself.
 * A key, a press or focus anywhere else ends it: the reader has moved on.
 */
function handOn(around: readonly HTMLElement[]) {
  stopHandingOn?.()
  let given: HTMLElement | null = null
  let settled: number | undefined
  const step = () => {
    const active = document.activeElement
    if (active && active !== document.body) {
      if (active !== given) stop()
      return
    }
    given = answerIn(around)
    given?.focus({ preventScroll: true })
    window.clearTimeout(settled)
    if (given && document.activeElement === given)
      settled = window.setTimeout(stop, SETTLED_MS)
  }
  const watch = new MutationObserver(step)
  const over = window.setTimeout(() => stop(), HAND_ON_MS)
  const stop = () => {
    watch.disconnect()
    window.clearTimeout(over)
    window.clearTimeout(settled)
    window.removeEventListener("keydown", stop, true)
    window.removeEventListener("pointerdown", stop, true)
    if (stopHandingOn === stop) stopHandingOn = null
  }
  stopHandingOn = stop
  watch.observe(document.body, { childList: true, subtree: true })
  window.addEventListener("keydown", stop, true)
  window.addEventListener("pointerdown", stop, true)
  queueMicrotask(() => {
    if (stopHandingOn === stop) step()
  })
}

/**
 * The buttons of an `ErrorState`. The error goes when the answer comes, and the
 * pressed button with it: focus that was in it goes on to the answer, as with
 * every control that vanishes, not to the start of the page. When it fails
 * again and the error is drawn anew, focus is on its Retry again.
 */
export function ErrorControls({
  home,
  ...props
}: React.ComponentProps<"div"> & {
  /** Where the error is written, when it is drawn elsewhere. */
  home?: HTMLElement | null
}) {
  const ref = useRef<HTMLDivElement>(null)
  useIsomorphicLayoutEffect(() => {
    const box = ref.current?.closest<HTMLElement>("[role=alert]")
    if (!box) return
    // The same page failed again: this is the answer.
    if (stopHandingOn && document.activeElement === document.body) {
      stopHandingOn()
      ref.current
        ?.querySelector<HTMLElement>("button, a[href]")
        ?.focus({ preventScroll: true })
    }
    return () => {
      // Still in the page here: React takes it out after this.
      if (!box.contains(document.activeElement)) return
      const around: HTMLElement[] = []
      for (let el = home ?? box.parentElement; el; el = el.parentElement) {
        around.push(el)
        if (el.id === "main") break
      }
      handOn(around)
    }
  }, [home])
  return <div ref={ref} {...props} />
}
