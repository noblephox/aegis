/** A row of a list that is put in order by dragging: where it starts and how high it is. */
export type RowBox = { top: number; height: number }

/** The same list with one item taken out and put in at another place. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/**
 * Where a row dragged by `dy` would land. It takes a neighbour's place once its
 * edge is past the middle of that neighbour, so a high row and a low one trade
 * places without flickering back and forth.
 */
export function dropIndex(boxes: readonly RowBox[], from: number, dy: number) {
  const top = boxes[from].top + dy
  const bottom = top + boxes[from].height
  const middle = (i: number) => boxes[i].top + boxes[i].height / 2
  let to = from
  while (to + 1 < boxes.length && bottom > middle(to + 1)) to++
  if (to === from) while (to > 0 && top < middle(to - 1)) to--
  return to
}

/** How far each row stands from its own place while one is on its way to `to`. */
export function rowOffset(
  boxes: readonly RowBox[],
  from: number,
  to: number,
  row: number
) {
  const { height } = boxes[from]
  if (row === from) {
    if (to <= from) return boxes[to].top - boxes[from].top
    return boxes[to].top + boxes[to].height - height - boxes[from].top
  }
  if (row > from && row <= to) return -height
  if (row < from && row >= to) return height
  return 0
}
