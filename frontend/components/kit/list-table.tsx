"use client"

import { cloneElement, isValidElement, useMemo } from "react"

import { Pager } from "@/components/kit/pager"
import {
  TableCore,
  type HeadCell,
  type TableProps,
} from "@/components/kit/table-core"
import {
  tableColumnClass,
  type ColumnLayout,
  type ColumnPriority,
  type ColumnWrap,
  type ListColumn,
} from "@/components/kit/table-columns"
import {
  useColumnVisibility,
  type ColumnOption,
} from "@/hooks/use-column-visibility"

export type { ColumnLayout, ColumnPriority, ColumnWrap, ListColumn }
export { tableColumnClass }

/** The Columns menu's entries: columns with a name (`label` or a string header). */
export function listColumnOptions<T>(columns: ListColumn<T>[]): ColumnOption[] {
  return columns.flatMap((column) => {
    const label =
      column.label ??
      (typeof column.header === "string" ? column.header : undefined)
    return label
      ? [{ id: column.id, label, hideable: column.hideable !== false }]
      : []
  })
}

/**
 * Three-state sort cycle shared with `DataTable` (TanStack Table):
 * opening order -> `first` (`asc` or `desc`) -> opposite -> opening order.
 * Where the opening order is one of the two, the other one follows it.
 */
function nextSort(
  current: string | undefined,
  field: string,
  first: "asc" | "desc",
  defaultSort: string
) {
  const firstToken = first === "desc" ? `-${field}` : field
  const secondToken = first === "desc" ? field : `-${field}`
  if (current === firstToken) return secondToken
  if (current === secondToken && current !== defaultSort) return defaultSort
  return firstToken
}

const same = <T,>(row: T) => row

export type ListTableProps<T> = TableProps<T> & {
  /** The table's accessible name. */
  label: string
  columns: ListColumn<T>[]
  rows: T[]
  getRowId: (row: T) => string
  /** The API's sort (`-fired_at`); header buttons cycle it. */
  sort?: string
  /**
   * The order the list opens with (`defaults.sort` of `useSearchState`).
   * Clearing a sort goes back to it, and nothing shows it as set. Left out:
   * the rows as they come (`"none"`).
   */
  defaultSort?: string
  onSortChange?: (sort: string) => void
  /** Center of the bottom controls row: a Pager (`steady` on a filtered list). */
  pager?: React.ReactNode
  /** Right side of the bottom controls row: a `PageSizeSelect` control. */
  rowsPerPage?: React.ReactNode
  /** Left side of the bottom controls row, for a table without a pager ("29 items"). */
  summary?: React.ReactNode
  /**
   * "Select all N" in the bulk bar: every row the filter matches, across
   * all pages. `count` is that total (the pager's); `ids` hands over their
   * ids when the operator asks, from memory or from the server (a promise).
   * If it fails, say so yourself (a toast) and reject: the selection is
   * left as it was. Left out, the bar offers "Select this page" only.
   */
  selectAll?: {
    count: number
    ids: (
      signal?: AbortSignal
    ) => readonly string[] | Promise<readonly string[]>
  }
  /** @deprecated Used only for the keyboard/touch Select trigger in `TableFooter` (default `"Select"`). */
  selectToggleLabel?: string
}

/**
 * The server-paged list table (jobs, events, audit logs): it renders the
 * page it is given and reports sort changes, so the server sorts and pages
 * with cursors. `DataTable` is the same table over rows it filters, sorts
 * and pages in the browser; both draw through `TableCore` (table-core.tsx),
 * where rows that open, Select Mode, the columns menu, the phone list
 * (`mobileRow`, `sortOptions`) and the footer are described.
 *
 * - `sort` is the signed API form (`-fired_at`, `defaultSort` when cleared);
 *   header buttons follow the shared 3-state cycle (`sortFirst` -> opposite ->
 *   `defaultSort`), matching `DataTable`.
 * - `loading` with no rows renders 6 skeleton rows (`skeletonRows={6}`),
 *   matching `DataTable`'s 6-row cap and `SkeletonTable`'s default.
 * - `pager`, `rowsPerPage` and `summary` fill the footer (`TableFooter`),
 *   which collapses to `sr-only` on desktop mouse and phone when no footer
 *   control is interactive (single-page tables).
 * - `selectAll` adds "Select all N" to the BulkBar; without it, "Select this
 *   page" only. Selection survives paging and a bulk action.
 *
 *   <ListTable label="Runs" columns={columns} rows={page.items} getRowId={(r) => r.id}
 *     rowHref={(r) => `/jobs/${r.id}`} sort={sort} onSortChange={setSort}
 *     loading={poll.loading} polling={poll.polling} empty={<NoMatches what="jobs" />}
 *     filters={<FilterBar ... />} pager={<Pager ... />} />
 */
export function ListTable<T>({
  columns,
  rows,
  getRowId,
  sort,
  defaultSort = "none",
  onSortChange,
  columnsKey,
  defaultHidden,
  skeletonRows = 6,
  pager,
  steady,
  ...props
}: ListTableProps<T>) {
  const resolvedSteady = steady ?? Boolean(props.filters)
  const resolvedPager =
    resolvedSteady &&
    isValidElement<{ steady?: boolean }>(pager) &&
    pager.type === Pager &&
    pager.props.steady === undefined
      ? cloneElement(pager, { steady: true })
      : pager
  const visibility = useColumnVisibility(
    columnsKey ?? null,
    useMemo(() => listColumnOptions(columns), [columns]),
    defaultHidden
  )
  const sortable = Boolean(onSortChange)
  const sized = useMemo(
    () =>
      columns.map((column) => ({
        ...column,
        sortable: sortable && Boolean(column.sort),
      })),
    [columns, sortable]
  )
  const heads: HeadCell[][] = [
    columns.map((column) => ({
      key: column.id,
      colId: column.id,
      layout: column,
      leaves: [column.id],
      content: column.header,
      sorted:
        column.sort && sort === column.sort
          ? "asc"
          : column.sort && sort === `-${column.sort}`
            ? "desc"
            : null,
      onSort:
        column.sort && onSortChange
          ? () =>
              onSortChange(
                nextSort(
                  sort,
                  column.sort!,
                  column.sortFirst ?? "asc",
                  defaultSort
                )
              )
          : undefined,
    })),
  ]
  return (
    <TableCore
      {...props}
      slot="list-table"
      columns={sized}
      heads={heads}
      rows={rows}
      total={
        isValidElement<{ total?: number }>(pager) && pager.type === Pager
          ? pager.props.total
          : undefined
      }
      rowKey={getRowId}
      original={same}
      visibility={visibility}
      columnsKey={columnsKey}
      sort={sort}
      defaultSort={defaultSort}
      onSortChange={onSortChange}
      skeletonRows={skeletonRows}
      steady={resolvedSteady}
      pager={resolvedPager}
    />
  )
}
