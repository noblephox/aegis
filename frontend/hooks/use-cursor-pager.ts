"use client"

import { useCallback, useState } from "react"

type Pager = {
  key: string
  /** Cursors of the pages visited so far; [0] is the first page (null). */
  stack: (string | null)[]
  /** Rows on each visited page before the current one, for "51–100 of 199". */
  offsets: number[]
}

const start = (key: string): Pager => ({ key, stack: [null], offsets: [0] })

/**
 * Cursor pagination state for a list endpoint (`next_cursor` / opaque
 * cursors). Going back pops the stack, so "Newer" always returns to the exact
 * page you saw. A new `resetKey` (the filters as a string) returns to page 1.
 *
 *   const pager = useCursorPager(JSON.stringify(filters))
 *   const poll = usePoll((signal) => api.tasks({ ...filters, cursor: pager.cursor }, { signal }),
 *                        { key: `${region}|${JSON.stringify(filters)}|${pager.cursor}`, every: 30_000 })
 *   <Pager total={page.total} offset={pager.offset} count={page.items.length}
 *          hasPrev={pager.hasPrev} hasNext={!!page.next_cursor}
 *          onPrev={pager.prev} onNext={() => pager.next(page.next_cursor, page.items.length)} />
 */
export function useCursorPager(resetKey: string) {
  const [state, setState] = useState<Pager>(() => start(resetKey))
  // New filters start over (adjusting state during render).
  if (state.key !== resetKey) setState(start(resetKey))
  const current = state.key === resetKey ? state : start(resetKey)

  const next = useCallback(
    (cursor: string | null | undefined, count: number) => {
      if (!cursor) return
      setState((s) =>
        // Pressed again before the page came: it is the one already asked for.
        s.stack[s.stack.length - 1] === cursor
          ? s
          : {
              ...s,
              stack: [...s.stack, cursor],
              offsets: [...s.offsets, s.offsets[s.offsets.length - 1] + count],
            }
      )
    },
    []
  )

  const prev = useCallback(() => {
    setState((s) =>
      s.stack.length > 1
        ? { ...s, stack: s.stack.slice(0, -1), offsets: s.offsets.slice(0, -1) }
        : s
    )
  }, [])

  const reset = useCallback(() => setState((s) => start(s.key)), [])

  return {
    cursor: current.stack[current.stack.length - 1],
    page: current.stack.length,
    offset: current.offsets[current.offsets.length - 1],
    hasPrev: current.stack.length > 1,
    next,
    prev,
    reset,
  }
}
