"use client"

import { useState } from "react"

/**
 * The widest each column has been since the table was mounted. A table's
 * rows change under it (a poll, the next page, a filter): uncuttable columns
 * may grow to hold wider values, but never shrink and grow again; columns in
 * `lockedIds` (flexible or wrapped/truncated columns that already absorb
 * longer text safely) lock at their first measured width so sorting or paging
 * a server-paged table never jumps columns sideways.
 *
 * Starts from the first rows' widths, so the first paint is the answer.
 */
export function useColumnWidthsSeen(
  now: Readonly<Record<string, number>>,
  lockedIds?: ReadonlySet<string>
): Readonly<Record<string, number>> {
  const [seen, setSeen] = useState(now)
  if (now === seen) return seen
  const wider = Object.entries(now).filter(([id, width]) => {
    const prev = seen[id]
    if (prev !== undefined && lockedIds?.has(id)) return false
    return width > (prev ?? 0)
  })
  if (!wider.length) return seen
  const next = { ...seen, ...Object.fromEntries(wider) }
  setSeen(next)
  return next
}

/**
 * The widths of the first rows a table had, for good: what decides which
 * columns show. A `keep:<id>` counts only when it came with its column's own
 * width; one that turns up later is not of the first rows.
 */
export function useFirstColumnWidths(
  now: Readonly<Record<string, number>>
): Readonly<Record<string, number>> {
  const [first, setFirst] = useState(now)
  if (now === first) return first
  const added = Object.entries(now).filter(
    ([id]) => first[id.replace(/^keep:/, "")] === undefined
  )
  if (!added.length) return first
  const next = { ...first, ...Object.fromEntries(added) }
  setFirst(next)
  return next
}
