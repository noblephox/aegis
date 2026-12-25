"use client"

import { useState } from "react"

/**
 * `value`, but while `keep` is true the one from before: what belongs to the
 * answer on screen (an empty list's words) waits for the next answer with it,
 * and does not follow the filters that were only asked for.
 */
export function useKept<T>(value: T, keep: boolean): T {
  const [kept, setKept] = useState<T>(() => value)
  if (keep) return kept
  if (!Object.is(kept, value)) setKept(() => value)
  return value
}
