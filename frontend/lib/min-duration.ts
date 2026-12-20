/**
 * Minimum visible duration for click-triggered async actions (`ActionButton`,
 * `BulkButton`, `ConfirmDialog`, `Retry`, `Mark all read`) so fast 10-40ms
 * responses never blink a spinner for 1-2 frames.
 */
export const MIN_ACTION_MS = 350

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now()
}

/**
 * Awaits `task()` and guarantees at least `minMs` elapse before resolving OR
 * rejecting, so button spinners, state updates, toasts, and dialog closes land
 * atomically with zero 1-frame blink and zero contradictory UI states.
 */
export async function withMinDuration<T>(
  task: () => Promise<T> | T,
  minMs = MIN_ACTION_MS
): Promise<T> {
  const start = nowMs()
  try {
    const result = await task()
    const remaining = minMs - (nowMs() - start)
    if (remaining > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, remaining)
      })
    }
    return result
  } catch (error) {
    const remaining = minMs - (nowMs() - start)
    if (remaining > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, remaining)
      })
    }
    throw error
  }
}
