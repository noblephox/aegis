"use client"

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"

export type PendingPhase = "idle" | "delayed" | "visible" | "exiting"

export type PendingPhaseOptions = {
  /** Wait before revealing indicator (ms). 0 = immediate (Tier 1); 150 = default (Tier 2/3). */
  delayMs?: number
  /** Minimum ms to stay in `"visible"` once revealed (prevents 151-350ms blinks). */
  minVisibleMs?: number
  /** Exit cross-fade duration (ms) after dwell completes. Collapses to 0 under reduced motion. */
  fadeOutMs?: number
}

export type PendingPhaseState = {
  phase: PendingPhase
  /** True in `"visible"` or `"exiting"` — indicator/skeleton should remain mounted. */
  show: boolean
  /** True in `"exiting"` — drive `opacity-0 pointer-events-none` exit fade. */
  exiting: boolean
  /** True while `active` OR `show` — holds data swap until exit completes. */
  holding: boolean
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now()
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/**
 * 4-state hysteresis machine for loading indicators, table dimming, and inline
 * skeletons (docs/DESIGN_GUIDELINES.md §7):
 *
 * - `delayMs` suppresses indicators on fast loads (< 150ms).
 * - `minVisibleMs` holds an already-shown indicator long enough to settle cleanly.
 * - `fadeOutMs` drives an optional exit cross-fade (0ms under reduced motion).
 */
export function usePendingPhase(
  active: boolean,
  options: PendingPhaseOptions = {}
): PendingPhaseState {
  const { delayMs = 150, minVisibleMs = 350, fadeOutMs = 0 } = options

  const [phase, setPhase] = useState<PendingPhase>(() =>
    active ? (delayMs <= 0 ? "visible" : "delayed") : "idle"
  )
  const [prevActive, setPrevActive] = useState(active)
  const shownAtRef = useRef<number | null>(null)
  const activeRef = useRef(active)

  // Commit synchronously before passive useEffect cleanups so a macrotask timer
  // queued in the previous state can never fire against a stale `active` flag.
  useIsomorphicLayoutEffect(() => {
    activeRef.current = active
  }, [active])

  if (active !== prevActive) {
    setPrevActive(active)
    if (active) {
      if (delayMs <= 0) {
        if (phase !== "visible") setPhase("visible")
      } else if (phase === "idle") {
        setPhase("delayed")
      } else if (phase === "exiting") {
        setPhase("visible")
      }
    } else if (phase === "delayed") {
      setPhase("idle")
    }
  }

  useEffect(() => {
    if (phase === "idle") {
      shownAtRef.current = null
      return
    }

    if (phase === "delayed") {
      if (!active) return
      const timer = window.setTimeout(() => {
        if (!activeRef.current) return
        shownAtRef.current = nowMs()
        setPhase("visible")
      }, delayMs)
      return () => window.clearTimeout(timer)
    }

    if (phase === "visible") {
      if (active) {
        if (shownAtRef.current === null) {
          shownAtRef.current = nowMs()
        }
        return
      }
      const elapsed =
        shownAtRef.current !== null ? nowMs() - shownAtRef.current : 0
      const remaining = Math.max(0, minVisibleMs - elapsed)
      const effectiveFade = prefersReducedMotion() ? 0 : fadeOutMs
      const timer = window.setTimeout(() => {
        if (activeRef.current) return
        shownAtRef.current = null
        setPhase(effectiveFade > 0 ? "exiting" : "idle")
      }, remaining)
      return () => window.clearTimeout(timer)
    }

    // phase === "exiting"
    if (active) return
    const effectiveFade = prefersReducedMotion() ? 0 : fadeOutMs
    // Small paint cushion when fading so opacity reaches 0 before unmount.
    const exitWait = effectiveFade > 0 ? effectiveFade + 24 : 0
    const timer = window.setTimeout(() => {
      if (activeRef.current) return
      setPhase("idle")
    }, exitWait)
    return () => window.clearTimeout(timer)
  }, [active, phase, delayMs, minVisibleMs, fadeOutMs])

  const show = phase === "visible" || phase === "exiting"
  return {
    phase,
    show,
    exiting: phase === "exiting",
    holding: active || show,
  }
}

/**
 * Latch for an externally driven boolean (`useTransition()` `isPending`,
 * `ErrorState` `retrying`, `StatusChip` `busy`): reveals immediately and holds
 * at least `minVisibleMs` so fast responses never blink.
 */
export function useMinimumBusy(
  busy: boolean,
  minVisibleMs = MIN_ACTION_MS
): boolean {
  return usePendingPhase(busy, {
    delayMs: 0,
    minVisibleMs,
    fadeOutMs: 0,
  }).show
}

/**
 * Guarded action runner for detail/toolbar mutations (`Re-evaluate`, `Pause`,
 * `Acknowledge`, `Save`). Prevents double clicks and enforces `minMs` atomic
 * settling via `withMinDuration` so spinner, state update, and toast land
 * together with zero 1-frame flash.
 */
export function useActionBusy(minMs = MIN_ACTION_MS) {
  const [busy, setBusy] = useState<string | null>(null)
  const lockRef = useRef<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const run = useCallback(
    async <T,>(
      key: string,
      fn: () => Promise<T> | T,
      options?: { minMs?: number }
    ): Promise<T | undefined> => {
      if (lockRef.current !== null) return undefined
      lockRef.current = key
      setBusy(key)
      try {
        return await withMinDuration(fn, options?.minMs ?? minMs)
      } finally {
        lockRef.current = null
        if (mountedRef.current) setBusy(null)
      }
    },
    [minMs]
  )

  return { busy, run }
}
