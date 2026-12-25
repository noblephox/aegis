"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { RefreshCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { usePendingPhase } from "@/hooks/use-pending-phase"
import { cn } from "@/lib/utils"

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"
const reducedMotionMedia = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null
const subscribeReducedMotion = (notify: () => void) => {
  const query = reducedMotionMedia()
  query?.addEventListener("change", notify)
  return () => query?.removeEventListener("change", notify)
}
const readReducedMotion = () => reducedMotionMedia()?.matches ?? false
const readServerReducedMotion = () => false

// One shared module-level ticker across all mounted <Freshness> instances.
// Hidden tabs pause ticking; returning to visible immediately refreshes.
const secondListeners = new Set<() => void>()
let secondTimer: ReturnType<typeof setInterval> | null = null
const onVisibilityChange = () => {
  if (document.visibilityState === "visible") {
    for (const listener of secondListeners) listener()
  }
}

function subscribeToSeconds(onChange: () => void) {
  if (!secondListeners.size) {
    secondTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        for (const listener of secondListeners) listener()
      }
    }, 1000)
    document.addEventListener("visibilitychange", onVisibilityChange)
  }
  secondListeners.add(onChange)
  return () => {
    secondListeners.delete(onChange)
    if (!secondListeners.size) {
      if (secondTimer) {
        clearInterval(secondTimer)
        secondTimer = null
      }
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }
}
const readServerSeconds = () => 0

/** "12s", "4m", "2h": an age for the line. */
function age(seconds: number) {
  return seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m`
      : `${Math.floor(seconds / 3600)}h`
}

/**
 * "updated 12s ago" plus a refresh button, for every polled screen. It ticks
 * on its own, so a frozen screen can’t pass for a live one. Pair it with
 * `usePoll`: `<Freshness {...poll} onRefresh={poll.reload} />`.
 *
 * When the last refresh failed (`error`), it says so in the danger tone and
 * keeps counting the age of what is on screen: "update failed · 2m old", or
 * "unavailable" when nothing has loaded yet. The page's ErrorState carries
 * the reason; this line only stops the old data passing for new.
 */
export function Freshness({
  updatedAt,
  loading: asked,
  polling,
  error,
  onRefresh,
  staleAfter = 60,
  className,
}: {
  updatedAt: number | null
  /** What the reader asked for is running (usePoll's `loading`): shown once it takes longer than 150ms. */
  loading?: boolean
  /** A quiet poll is running (usePoll's `polling`): shown the same way. */
  polling?: boolean
  /** The last refresh failed (usePoll's `error`); the data shown is older. */
  error?: string | null
  onRefresh: () => void
  /** Seconds after which the age turns warn. */
  staleAfter?: number
  className?: string
}) {
  // The clock as the label needs it: every second for the first minute,
  // then once a minute (once an hour past one), plus the moment it turns
  // stale, so a quiet screen doesn't re-render every second.
  const readSeconds = useCallback(() => {
    const now = Math.floor(Date.now() / 1000)
    if (!updatedAt) return now
    const from = Math.round(updatedAt / 1000)
    const since = now - from
    if (since < 60) return now
    const step = since < 3600 ? 60 : 3600
    const shown = Math.floor(since / step) * step
    return from + (since > staleAfter && shown <= staleAfter ? since : shown)
  }, [updatedAt, staleAfter])
  const now = useSyncExternalStore(
    subscribeToSeconds,
    readSeconds,
    readServerSeconds
  )
  const seconds =
    updatedAt && now ? Math.max(0, now - Math.round(updatedAt / 1000)) : null
  const stale = seconds !== null && seconds > staleAfter
  const failed = !!error
  const reduced = useSyncExternalStore(
    subscribeReducedMotion,
    readReducedMotion,
    readServerReducedMotion
  )
  // A quick poll passes unseen; one shown spins a whole turn (`spinning`).
  const loading = usePendingPhase(Boolean(asked || polling), {
    delayMs: 150,
    minVisibleMs: 0,
  }).show
  const [spinning, setSpinning] = useState(loading)
  if (loading && !spinning) {
    setSpinning(true)
  }
  if (!loading && spinning && reduced) {
    setSpinning(false)
  }
  useEffect(() => {
    if (loading || !spinning) return
    const fallback = window.setTimeout(() => setSpinning(false), 560)
    return () => window.clearTimeout(fallback)
  }, [loading, spinning])

  const handleRefresh = () => {
    if (spinning || loading) return
    if (!reduced) setSpinning(true)
    onRefresh()
  }

  return (
    <div
      className={cn(
        "flex items-center gap-0.5 text-xs text-muted-foreground",
        className
      )}
    >
      <span
        className={cn(
          // Reserve "updated 59s ago" width when right-aligned so the Refresh
          // button stays pinned across 9s -> 10s; inside left-aligned page-status
          // drop the invisible reservation so shorter strings sit snug beside Refresh.
          "inline-grid text-right whitespace-nowrap tabular-nums in-data-[slot=page-status]:text-left",
          stale && "text-warn-fg",
          failed && "text-danger-fg"
        )}
      >
        <span
          aria-hidden
          className="invisible col-start-1 row-start-1 in-data-[slot=page-status]:hidden"
        >
          updated 59s ago
        </span>
        <span className="col-start-1 row-start-1">
          {failed ? (
            updatedAt === null ? (
              "unavailable"
            ) : seconds === null ? (
              "update failed"
            ) : (
              `update failed · ${age(seconds)} old`
            )
          ) : updatedAt === null ? (
            "loading..."
          ) : seconds === null ? (
            "\u00A0"
          ) : (
            `updated ${age(seconds)} ago`
          )}
        </span>
      </span>
      {/* Announce arrivals and failures, not the per-second tick. Guarded on
          `now` (0 during SSR) so wall-clock Date.now() never mismatches on hydration. */}
      <span className="sr-only" aria-live="polite">
        {failed
          ? "Update failed; the data shown is older."
          : updatedAt && now
            ? `Data refreshed at ${new Date(updatedAt).toISOString().slice(11, 19)} UTC`
            : ""}
      </span>
      <Button
        variant="ghost"
        size="icon"
        onClick={handleRefresh}
        disabled={spinning || loading}
        aria-busy={spinning || loading || undefined}
        // Disabled while refreshing, but it keeps keyboard focus (Base UI):
        // a refresh never drops the focused button's place to <body>.
        focusableWhenDisabled
        aria-label="Refresh now"
      >
        <RefreshCwIcon
          data-slot={spinning ? "spinner" : undefined}
          className={cn(spinning && "animate-spin")}
          style={spinning ? { animationDuration: "500ms" } : undefined}
          onAnimationIteration={() => {
            if (!loading) setSpinning(false)
          }}
          aria-hidden
        />
      </Button>
    </div>
  )
}
