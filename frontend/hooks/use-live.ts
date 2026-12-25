"use client"

import { useState, useSyncExternalStore } from "react"

import { usePoll, type PollState } from "@/hooks/use-poll"

/**
 * usePoll seeded with the payload the Server Component already fetched, so
 * first paint has data and a refresh never shows a skeleton; reading a seed
 * again is a quiet poll (`polling`). The seed is used only while `key` is still the key it was fetched for (`initialKey`,
 * defaults to the first key), and only until the first answer has arrived:
 * a filter change waits for its own answer, and switching back to the first
 * key later never brings the page-load data back as if it were current.
 *
 * Seeded with `initialAt` (when the server read it: `withReadTime` in lib/server-api),
 * the first client fetch waits `every` only while the seed is younger than
 * SEED_FRESH_MS: a page load reads the backend once, not twice, but a seed Next brings
 * back from its client cache (browser back/forward) is read again at once and shown
 * with its own age. Without `initialAt` the first fetch runs on mount, as before 3.3.
 * While seeded, `updatedAt` is `initialAt` (never later than the mount).
 *
 *   const live = useLive((signal) => api.overview(region, { signal }),
 *                        { every: 30_000, key: region, initial: overview, initialAt })
 */
/** A seed read longer ago than this is read again on mount (F-K1, foundation review 3). */
export const SEED_FRESH_MS = 5_000

export function useLive<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  {
    every = 0,
    key = "",
    initial,
    initialKey,
    initialAt,
    keepPreviousData = false,
  }: {
    every?: number
    key?: string
    initial?: T
    initialKey?: string
    /** When the server read `initial` (epoch ms): `withReadTime`. */
    initialAt?: number
    /** Keep existing rows mounted when `key` changes (filters, sorts, paging). */
    keepPreviousData?: boolean
  } = {}
): PollState<T> & { seeded: boolean } {
  const [readAt] = useState(initialAt)
  // Deterministically null during SSR and hydration (no Date.now() in render);
  // captured once on the client after hydration via useSyncExternalStore.
  const [mountStore] = useState(() => {
    let at: number | null = null
    return {
      subscribe: () => () => {},
      getSnapshot: () => (at ??= Date.now()),
      getServerSnapshot: () => null as number | null,
    }
  })
  const mountedAt = useSyncExternalStore(
    mountStore.subscribe,
    mountStore.getSnapshot,
    mountStore.getServerSnapshot
  )
  const seededAt =
    readAt !== undefined
      ? mountedAt !== null
        ? Math.min(readAt, mountedAt)
        : readAt
      : (mountedAt ?? 0)

  const [firstKey] = useState(key)
  const seedKey = initialKey ?? firstKey
  // Only a seed that matched the mounted key is ever valid as initial or
  // kept-previous data; a mismatched initialKey on mount must not leak.
  const [seedMatchedOnMount] = useState(
    initial !== undefined && key === seedKey
  )
  const poll = usePoll(fetcher, {
    every,
    key,
    keepPreviousData,
    seeded: seedMatchedOnMount,
    // Only a young seed that fits the current key stands in for the first read.
    // Evaluated in usePoll's mount effect so render never calls Date.now().
    delayFirst:
      initial !== undefined &&
      readAt !== undefined &&
      (initialKey === undefined || initialKey === key)
        ? () => {
            const age = Date.now() - readAt
            return age >= 0 && age < SEED_FRESH_MS
          }
        : false,
  })
  // Once any answer has landed the seed is stale for good. State adjusted
  // during render (not a ref, which render must not read): React re-renders
  // at once with the new value.
  const [answered, setAnswered] = useState(false)
  if (!answered && poll.data !== undefined) setAnswered(true)
  const seeded =
    seedMatchedOnMount &&
    !answered &&
    poll.data === undefined &&
    poll.error === null &&
    (key === seedKey || keepPreviousData)
  return {
    ...poll,
    data: seeded ? initial : poll.data,
    initial: seeded ? false : poll.initial,
    updatedAt: seeded ? (poll.updatedAt ?? seededAt) : poll.updatedAt,
    seeded,
  }
}
