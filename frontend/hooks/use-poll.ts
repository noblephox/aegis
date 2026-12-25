"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { errorReason } from "@/lib/api"

export type PollState<T> = {
  data: T | undefined
  error: string | null
  /** What the reader asked for is on its way: the first load, a new `key` (a filter, a sort, a
   *  page) or `reload`; from its first moment to its answer. Pass it on: the tables dim the old
   *  rows, `Freshness` spins, and both wait 150ms themselves before they show it. */
  loading: boolean
  /** The clock's own request is running; nobody asked. Pass it on too: `Freshness` spins and a
   *  list is marked `aria-busy`, and nothing dims. Never true together with `loading`. */
  polling: boolean
  /** True only until the first answer, so a refresh never flashes the skeleton. */
  initial: boolean
  /** When the displayed data arrived, for <Freshness>. */
  updatedAt: number | null
  /**
   * When the request behind the displayed data was sent. Compare a local
   * edit's time with this, not with updatedAt: a poll sent before the edit
   * can land after it and still carry the old value.
   */
  requestedAt: number | null
  /** Abort any request in flight and fetch again now. */
  reload: () => void
}

type Snapshot<T> = {
  key: string
  data: T | undefined
  error: string | null
  initial: boolean
  updatedAt: number | null
  requestedAt: number | null
}

const fresh = <T>(key: string): Snapshot<T> => ({
  key,
  data: undefined,
  error: null,
  initial: true,
  updatedAt: null,
  requestedAt: null,
})

/**
 * Fetch on mount and every `every` ms, keeping the last good value on screen
 * while a refresh runs.
 *
 * - The fetcher gets an AbortSignal: pass it to request() so a superseded or
 *   unmounted poll is cancelled, not just ignored.
 * - A hidden tab stops polling and catches up when it becomes visible.
 * - After failures in a row it backs off: the 2nd waits 2 intervals, the 3rd
 *   4, then 8 at most; the first good answer (or `reload`) resets it.
 * - `loading` is for what the reader asked, `polling` for the quiet refresh
 *   every `every` ms. A question stays one until it is answered or has failed.
 * - Change `key` to switch to another resource: the state starts over, so the
 *   previous resource is never shown as the current one.
 *
 *   const poll = usePoll((signal) => api.jobs({ signal }), { every: 15_000 })
 */
export function usePoll<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  {
    every = 0,
    key = "",
    delayFirst = false,
    seeded = false,
    keepPreviousData = false,
  }: {
    every?: number
    key?: string
    /**
     * Skip the fetch on mount: the first one comes after `every` (the page already has
     * the data, seeded by its server render: useLive). Accepts a boolean or a predicate
     * evaluated on mount (so callers avoid reading Date.now() during render). A new key
     * or interval fetches at once as ever.
     */
    delayFirst?: boolean | (() => boolean)
    /** The page shows data for the first key already (useLive): the first read is a quiet one. */
    seeded?: boolean
    /**
     * Keep the previous key's `data` mounted while fetching a new `key` (filters,
     * sorts, paging) instead of resetting `data` to `undefined`. `loading` is true
     * until the answer, so a table can dim the old rows when it takes long.
     */
    keepPreviousData?: boolean
  } = {}
): PollState<T> {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>(() => fresh(key))
  const [running, setRunning] = useState<"asked" | "poll" | null>(null)
  // The reader waits for an answer; a tick that takes over an unanswered
  // question (a new interval, StrictMode) goes on as that question.
  const asked = useRef(!seeded)
  const askedKey = useRef(key)
  // Tracks whether any real fetch has run and which (key, every) was delayed
  // on initial mount, so React StrictMode's double-effect run preserves delayFirst.
  const hasFetched = useRef(false)
  const delayed = useRef<{ key: string; every: number } | null>(null)
  const generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const latest = useRef(fetcher)
  const latestDelayFirst = useRef(delayFirst)

  useEffect(() => {
    latest.current = fetcher
    latestDelayFirst.current = delayFirst
  })

  // A new key adjusts state during render (per the React docs). By default it
  // starts fresh so another resource is never shown as the current one; when
  // `keepPreviousData` is true, existing data stays mounted while the new key
  // fetches (matching DESIGN_GUIDELINES.md filter/sort transitions).
  const keyChanged = snapshot.key !== key
  const current = keyChanged
    ? keepPreviousData && snapshot.data !== undefined
      ? { ...snapshot, key, error: null }
      : fresh<T>(key)
    : snapshot
  if (keyChanged) {
    setSnapshot(current)
    // The effect below asks for the new key: true from this render on.
    if (running !== "asked") setRunning("asked")
  }

  // A tick never aborts an answer still on its way: with a backend slower
  // than `every`, aborting on every tick meant no answer ever landed.
  const inFlightRef = useRef(false)
  // Failures in a row, and the ticks still to skip before the next try.
  const misses = useRef(0)
  const skip = useRef(0)

  const run = useCallback(async () => {
    hasFetched.current = true
    const mine = ++generation.current
    inFlightRef.current = true
    setRunning(asked.current ? "asked" : "poll")
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const requestedAt = Date.now()
    try {
      const value = await latest.current(abort.signal)
      if (mine !== generation.current) return
      asked.current = false
      misses.current = 0
      setSnapshot({
        key,
        data: value,
        error: null,
        initial: false,
        updatedAt: Date.now(),
        requestedAt,
      })
    } catch (caught) {
      if (mine !== generation.current || abort.signal.aborted) return
      asked.current = false
      misses.current++
      skip.current = Math.min(2 ** (misses.current - 1), 8) - 1
      const message = errorReason(caught, "The request failed.")
      setSnapshot((previous) => ({
        ...previous,
        key,
        error: message,
        initial: false,
      }))
    } finally {
      if (mine === generation.current) {
        inFlightRef.current = false
        setRunning(null)
      }
    }
  }, [key])

  const reload = useCallback(() => {
    skip.current = 0
    asked.current = true
    run()
  }, [run])

  const hasDelayFirst = Boolean(delayFirst)

  useEffect(() => {
    if (askedKey.current !== key) {
      askedKey.current = key
      asked.current = true
    }
    // Subscribing to an external source: the first fetch belongs here (unless the page
    // was seeded: delayFirst, then the first tick does it). StrictMode re-runs this
    // effect with the same (key, every) before any fetch has occurred, which keeps the delay.
    const alreadyDelayedHere =
      delayed.current !== null &&
      delayed.current.key === key &&
      delayed.current.every === every
    const shouldDelay =
      hasDelayFirst &&
      every > 0 &&
      !hasFetched.current &&
      (alreadyDelayedHere ||
        (delayed.current === null &&
          (typeof latestDelayFirst.current === "function"
            ? latestDelayFirst.current()
            : latestDelayFirst.current)))
    if (shouldDelay) {
      delayed.current = { key, every }
    } else {
      run()
    }
    const stop = () => {
      generation.current++
      inFlightRef.current = false
      controller.current?.abort()
    }
    if (!every) return stop
    const tick = () => {
      if (document.visibilityState !== "visible" || inFlightRef.current) return
      if (skip.current > 0) {
        skip.current--
        return
      }
      run()
    }
    // Coming back to the tab catches up at once, backoff or not.
    const onVisible = () => {
      skip.current = 0
      tick()
    }
    const timer = setInterval(tick, every)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      stop()
      clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [run, every, key, hasDelayFirst])

  return {
    data: current.data,
    error: current.error,
    loading: running === "asked",
    polling: running === "poll",
    initial: current.initial,
    updatedAt: current.updatedAt,
    requestedAt: current.requestedAt,
    reload,
  }
}
