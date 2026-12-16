/**
 * Facet filters over a list of rows (a `FilterBar`'s pills): which rows are
 * left, and the count to show beside each option of each filter. A thin
 * front over `filterRows` (lib/filter-engine.ts), where the matching and the
 * counting live; every facet is an "is any of" rule.
 *
 * - Different filters narrow together (AND).
 * - Several picks in one filter widen it (OR), whether a row has one value
 *   (its status) or several (its tags: any of the picked tags).
 * - An option's count is what picking it would give: it leaves out the
 *   filter's own picks, so ticking one option never zeroes the others.
 *
 * Narrow by anything that is not a list of options (a search, a date range)
 * before calling it. For precise queries (is not, numbers, dates, is empty)
 * use `QueryFilters` and the engine itself.
 *
 *   const { rows, counts } = facet(found, {
 *     status: { picked: statuses, of: (item) => item.status },
 *     tags: { picked: tags, of: (item) => item.tags },
 *   })
 *   counts.status.failed ?? 0
 */
import {
  filterRows,
  type FilterFieldSchema,
  type FilterRule,
} from "@/lib/filter-engine"

export type Facet<T> = {
  /** The picked values; none = the filter is off. */
  picked: readonly string[]
  /** The row's value, or values. */
  of: (row: T) => string | readonly string[]
}

/** A filter's picks as the URL keeps them: a deduplicated comma list. */
export function picksOf(param: string | null | undefined): string[] {
  return param ? [...new Set(param.split(",").filter(Boolean))] : []
}

export function facet<T, K extends string>(
  rows: readonly T[],
  facets: Record<K, Facet<T>>
): { rows: T[]; counts: Record<K, Record<string, number>> } {
  const names = Object.keys(facets) as K[]
  const fields: FilterFieldSchema<T>[] = names.map((id) => ({
    id,
    label: id,
    kind: "multiselect",
    getValue: facets[id].of,
  }))
  const rules: FilterRule[] = names.map((id) => ({
    id,
    field: id,
    operator: "any_of",
    values: facets[id].picked,
  }))
  const out = filterRows(rows, rules, fields)
  return out as { rows: T[]; counts: Record<K, Record<string, number>> }
}
