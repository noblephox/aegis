"use client"

import { useCallback, useMemo, useRef, useState } from "react"

import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  flexRender,
  globalFilteringFeature,
  metaHelper,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnVisibilityState,
  type PaginationState,
  type Row,
  type RowData,
  type SortingState,
} from "@tanstack/react-table"

import { contentWidth } from "@/components/kit/cell-width"
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  PageSizeSelect,
  Pager,
} from "@/components/kit/pager"
import {
  TableCore,
  type CoreColumn,
  type HeadCell,
  type TableProps,
} from "@/components/kit/table-core"
import type { ColumnLayout } from "@/components/kit/table-columns"
import {
  useColumnVisibility,
  type ColumnOption,
} from "@/hooks/use-column-visibility"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { usePageSizePref } from "@/hooks/use-page-size-pref"
import { useSearchState } from "@/hooks/use-search-state"
import { num } from "@/lib/format"

export { hiddenByWidth } from "@/components/kit/table-core"

/**
 * The feature set every list table uses (TanStack Table v9 registers
 * features explicitly). Build columns against it:
 *
 *   const columns: Columns<Invoice> = [{ accessorKey: "name", header: "Name" }]
 *
 * A column's layout goes in `meta`: the same fields as a `ListColumn`
 * (`ColumnLayout` in table-columns.ts).
 */
export const tableKit = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  columnVisibilityFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
  },
  filterFns: { includesString: filterFn_includesString },
  columnMeta: metaHelper<ColumnLayout>(),
})

export type TableKit = typeof tableKit
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- columns hold mixed value types
export type Columns<TData extends RowData> = ColumnDef<TableKit, TData, any>[]

/** Rows looked at for the column widths; past that, the rest look like these. */
const MEASURED_ROWS = 200

export type ResolvedTanStackLeaf<TData extends RowData> = {
  id: string
  column: Columns<TData>[number]
}

/**
 * Flattens TanStack `Columns<TData>` (including column groups) using the exact
 * leaf ID derivation from `@tanstack/table-core/constructColumn`:
 * `id ?? String(accessorKey).replaceAll(".", "_") ?? (typeof header === "string" ? header : undefined)`.
 */
export function flattenTanStackLeafColumns<TData extends RowData>(
  columns: Columns<TData>
): ResolvedTanStackLeaf<TData>[] {
  const out: ResolvedTanStackLeaf<TData>[] = []
  const visit = (cols: Columns<TData>) => {
    for (const column of cols) {
      if ("columns" in column && Array.isArray(column.columns)) {
        visit(column.columns as Columns<TData>)
        continue
      }
      const accessorKey =
        "accessorKey" in column ? column.accessorKey : undefined
      const accessorKeyString =
        accessorKey === undefined ? undefined : String(accessorKey)
      const id =
        column.id ??
        accessorKeyString?.replaceAll(".", "_") ??
        (typeof column.header === "string" ? column.header : undefined)
      if (id) out.push({ id, column })
    }
  }
  visit(columns)
  return out
}

/**
 * The Columns menu's entries for a column set: every leaf column with a name
 * (`meta.label`, else a string `header`). Columns with neither (the row-menu
 * column) are not listed and always show.
 */
export function columnOptionsOf<TData extends RowData>(
  columns: Columns<TData>
): ColumnOption[] {
  return flattenTanStackLeafColumns(columns).flatMap(({ id, column }) => {
    const label =
      column.meta?.label ??
      (typeof column.header === "string" ? column.header : undefined)
    if (!label) return []
    return [
      {
        id,
        label,
        hideable:
          column.meta?.hideable !== false && column.enableHiding !== false,
      },
    ]
  })
}

/** TanStack's visibility state for a set of hidden ids. */
export function visibilityState(
  hidden: ReadonlySet<string>
): ColumnVisibilityState {
  return Object.fromEntries([...hidden].map((id) => [id, false]))
}

/**
 * Draws a column's cell or header. `flexRender` makes the column's function
 * the component type, so a `columns` array rebuilt on a state change remounts
 * every cell: an open RowMenu snapped shut and lost the focus. Called from
 * here instead, the cell keeps its place.
 */
function ColumnSlot<P extends object>({
  render,
  context,
}: {
  render: unknown
  context: P
}): React.ReactNode {
  return isPlainFunction(render)
    ? (render as (context: P) => React.ReactNode)(context)
    : flexRender(render as React.ComponentType<P>, context)
}

function isPlainFunction(value: unknown) {
  return typeof value === "function" && !value.prototype?.isReactComponent
}

/**
 * The list table every panel has, over rows it filters, sorts and pages in
 * the browser (TanStack Table): `ListTable` with its rows worked out here.
 * Both draw through `TableCore` (table-core.tsx), where rows that open
 * (`rowHref`, `onRowOpen`, `activeRowId`), Select Mode (`selection`,
 * `bulkActions`), the columns menu (`columnsKey`), filters above, the
 * phone list (`mobileRow`, `sortOptions`) and the footer are described.
 *
 * - `urlState` keeps the sort and the page in the URL (`?sort=-name&page=2`),
 *   so reload, Back and a shared link restore them: set it on every list
 *   screen's table (a string is a key prefix, for a page with two tables).
 *   The page must render per request or sit inside `<Suspense>`, as for
 *   `useSearchState`. Without it sort and page are the table's own state.
 * - Polled data keeps its page: a refresh never jumps back to page 1, and a
 *   page that no longer exists is clamped. Changing the filter goes to page 1.
 * - The search matches columns that allow it; set `enableGlobalFilter: false`
 *   on columns like timestamps whose text would match everything.
 * - Filtering, sorting and paging run in the browser. That covers up to
 *   200 rows; beyond that, page on the server with `ListTable`.
 *   A table never scrolls on its own: long data is always paged.
 * - Sorting follows the shared 3-state cycle (`first` -> opposite -> unsorted /
 *   `"none"`), matching `ListTable`.
 * - `loading` with no rows renders `Math.min(pageSize, 6)` skeleton rows
 *   (matching `ListTable`'s 6 rows and `SkeletonTable`'s default).
 * - The footer: centered `Pager` (or `summary` on one page) and the
 *   rows-per-page select, remembered under `pageSizeKey` (defaulting to
 *   `columnsKey` when `showPageSize !== false`). Pass `density="compact"` for
 *   tables inside cards or dialogs. When everything fits on one page with no
 *   interactive footer controls, `TableFooter` collapses to `sr-only` on
 *   desktop mouse and phone (matching `ListTable`). The BulkBar offers
 *   "Select all N" (every row the filter matches). Pass `label` and `getRowId`
 *   on screens for accessible naming and stable row identity.
 * - Column groups get a head row of their own.
 */
export function DataTable<TData extends RowData>(
  props: DataTableProps<TData>
) {
  return props.urlState ? (
    <DataTableInUrl {...props} />
  ) : (
    <DataTableView {...props} />
  )
}

/** Sort and page, held by whoever owns them: the table or the URL. */
type TableView = {
  sorting: SortingState
  pageIndex: number
  /** One write for both: a new sort also goes back to page 1. */
  set: (next: { sorting?: SortingState; pageIndex?: number }) => void
}

/** `-name` is name, descending; `none` is "unsorted" when there is a default. */
function sortToken(sorting: SortingState) {
  const first = sorting[0]
  if (!first) return "none"
  return first.desc ? `-${first.id}` : first.id
}

function parseSort(token: string): SortingState {
  if (token === "none" || token === "") return []
  const desc = token.startsWith("-")
  return [{ id: desc ? token.slice(1) : token, desc }]
}

function DataTableInUrl<TData extends RowData>(props: DataTableProps<TData>) {
  const { urlState, initialSorting = [], columns } = props
  const defaultSort = sortToken(initialSorting)
  const sortFields = useMemo(
    () =>
      flattenTanStackLeafColumns(columns)
        .filter(({ column }) => {
          if (column.enableSorting === false) return false
          if (column.enableSorting === true) return true
          return (
            ("accessorKey" in column && column.accessorKey !== undefined) ||
            ("accessorFn" in column && column.accessorFn !== undefined)
          )
        })
        .map(({ id }) => id),
    [columns]
  )
  const [params, setParams] = useSearchState(
    { sort: defaultSort, page: "1" },
    {
      prefix: typeof urlState === "string" ? urlState : undefined,
      sortFields,
    }
  )
  const sorting = useMemo(() => parseSort(params.sort), [params.sort])
  const pageIndex = Math.max(0, (Number.parseInt(params.page, 10) || 1) - 1)
  const set = useCallback<TableView["set"]>(
    (next) => {
      const write: Partial<Record<"sort" | "page", string>> = {}
      if (next.sorting) write.sort = sortToken(next.sorting)
      if (next.pageIndex !== undefined) write.page = String(next.pageIndex + 1)
      setParams(write)
    },
    [setParams]
  )
  const view = useMemo(
    () => ({ sorting, pageIndex, set }),
    [sorting, pageIndex, set]
  )
  return <DataTableView {...props} view={view} />
}

export type DataTableProps<TData extends RowData> = TableProps<TData> & {
  columns: Columns<TData>
  data: TData[]
  /** Text matched against every column that allows global filtering. */
  globalFilter?: string
  /** Optional external filter key: changing it resets pagination to page 1. */
  filterKey?: string
  /** A stable id per row (the resource name), so rows keep identity across polls. */
  getRowId?: (row: TData) => string
  /** Rows per page (defaults to `DEFAULT_PAGE_SIZE`, 20). */
  pageSize?: number
  /** Choices offered in the footer's rows-per-page selector (default `[10, 20, 50, 100, 200]`). */
  pageSizeOptions?: readonly number[]
  /**
   * Key under which the rows-per-page choice is persisted in localStorage and
   * the SSR cookie. Defaults to `columnsKey` unless `showPageSize === false`;
   * pass `false` to disable page-size persistence independently of `columnsKey`.
   */
  pageSizeKey?: string | false
  /** Show the rows-per-page selector in the footer (defaults to true for filtered or multi-page tables). */
  showPageSize?: boolean
  /** Controlled page-size callback. When omitted, `DataTable` manages (and persists by `pageSizeKey`) its own page size. */
  onPageSizeChange?: (pageSize: number) => void
  initialSorting?: SortingState
  /** Keep the sort and the page in the URL (`?sort=-name&page=2`) so reload,
   *  Back and a shared link restore them. A string is a key prefix
   *  (`"events"` -> `events_sort`, `events_page`) for a page with two tables. */
  urlState?: boolean | string
  /** The footer's count when everything fits on one page (defaults to
   *  "{total} items" when `showTotal` is true; a paged table shows its range). */
  summary?: React.ReactNode
  /** Show that one-page count (default `true`). */
  showTotal?: boolean
  /** Called before paint when the first visible row on the current page changes
   *  (e.g. so an adjacent inspector follows the displayed sort/filter/page). */
  onFirstRowChange?: (row: TData | null) => void
}

function DataTableView<TData extends RowData>({
  view,
  columns,
  data,
  globalFilter = "",
  filterKey,
  getRowId,
  loading = false,
  pageSize = DEFAULT_PAGE_SIZE,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  pageSizeKey,
  showPageSize,
  onPageSizeChange,
  initialSorting = [],
  columnsKey,
  defaultHidden,
  filters,
  steady = Boolean(filters),
  summary,
  showTotal = true,
  activeRowId,
  onFirstRowChange,
  skeletonRows,
  ...props
}: DataTableProps<TData> & {
  /** Sort and page kept outside the table (the URL) in place of its own. */
  view?: TableView
}) {
  const optionUpper = pageSizeOptions.reduce(
    (acc, n) => (Number.isFinite(n) ? Math.max(acc, Math.trunc(n)) : acc),
    MAX_PAGE_SIZE
  )
  const optionLower = pageSizeOptions.reduce(
    (acc, n) =>
      Number.isFinite(n) && n > 0 ? Math.min(acc, Math.trunc(n)) : acc,
    MIN_PAGE_SIZE
  )
  const safePropPageSize =
    Number.isFinite(pageSize) && pageSize >= 1
      ? Math.min(optionUpper, Math.max(1, Math.trunc(pageSize)))
      : DEFAULT_PAGE_SIZE
  const prefMin = Math.min(optionLower, safePropPageSize)
  const prefMax = Math.max(optionUpper, safePropPageSize)
  const allowedPageSizes = useMemo(() => {
    if (pageSizeOptions.length === 0) return undefined
    return pageSizeOptions.includes(safePropPageSize)
      ? pageSizeOptions
      : [...pageSizeOptions, safePropPageSize]
  }, [pageSizeOptions, safePropPageSize])
  const isPageSizeControlled = Boolean(onPageSizeChange)
  const resolvedPageSizeKey =
    isPageSizeControlled || showPageSize === false || pageSizeKey === false
      ? null
      : (pageSizeKey ?? columnsKey ?? null)
  const [prefPageSize, setPrefPageSize] = usePageSizePref(
    resolvedPageSizeKey,
    safePropPageSize,
    { min: prefMin, max: prefMax, allowed: allowedPageSizes }
  )
  const safePageSize = isPageSizeControlled ? safePropPageSize : prefPageSize
  const columnOptions = useMemo(() => columnOptionsOf(columns), [columns])
  const visibility = useColumnVisibility(
    columnsKey ?? null,
    columnOptions,
    defaultHidden
  )
  const columnVisibility = useMemo(
    () => visibilityState(visibility.hidden),
    [visibility.hidden]
  )
  // Sort and page: the table's own, or the caller's (`urlState`).
  const [ownSorting, setOwnSorting] = useState<SortingState>(initialSorting)
  const [ownPageIndex, setOwnPageIndex] = useState(0)
  const sorting = view ? view.sorting : ownSorting
  const storedPageIndex = view ? view.pageIndex : ownPageIndex
  const viewSet = view?.set
  const setView = useCallback<TableView["set"]>(
    (next) => {
      if (viewSet) {
        viewSet(next)
        return
      }
      if (next.sorting) setOwnSorting(next.sorting)
      if (next.pageIndex !== undefined) setOwnPageIndex(next.pageIndex)
    },
    [viewSet]
  )
  const handlePageSizeChange = useCallback(
    (next: number) => {
      const clamped = Number.isFinite(next)
        ? Math.min(prefMax, Math.max(prefMin, Math.trunc(next)))
        : safePropPageSize
      if (onPageSizeChange) {
        onPageSizeChange(clamped)
      } else {
        setPrefPageSize(clamped)
      }
    },
    [onPageSizeChange, prefMax, prefMin, safePropPageSize, setPrefPageSize]
  )
  // A new filter or page size starts from page 1. This render already shows
  // page 1; the stored page follows before paint.
  const resetKey = `${globalFilter}|${filterKey ?? ""}|${safePageSize}`
  const [resetSeen, setResetSeen] = useState(resetKey)
  const filterChanged = resetSeen !== resetKey
  const effectivePagination = useMemo<PaginationState>(
    () => ({
      pageIndex: filterChanged ? 0 : storedPageIndex,
      pageSize: safePageSize,
    }),
    [filterChanged, storedPageIndex, safePageSize]
  )
  useIsomorphicLayoutEffect(() => {
    if (!filterChanged) return
    setResetSeen(resetKey)
    setView({ pageIndex: 0 })
  }, [filterChanged, resetKey, setView])

  const stableGetRowId = useCallback(
    (row: TData) => (getRowId ? getRowId(row) : ""),
    [getRowId]
  )

  const table = useTable({
    features: tableKit,
    data,
    columns,
    state: {
      sorting,
      globalFilter,
      pagination: effectivePagination,
      columnVisibility,
    },
    onSortingChange: (updater) => {
      setView({
        sorting: typeof updater === "function" ? updater(sorting) : updater,
        pageIndex: 0,
      })
    },
    onPaginationChange: (updater) => {
      const next =
        typeof updater === "function" ? updater(effectivePagination) : updater
      setView({ pageIndex: next.pageIndex })
    },
    getRowId: getRowId ? stableGetRowId : undefined,
    globalFilterFn: "includesString",
    // Polls hand in a new array every time; that must not reset the page.
    autoResetPageIndex: false,
  })

  // From every row, not just this page's: paging moves no column.
  const coreRows = table.getCoreRowModel().rows
  const measureRows = useMemo(
    () => coreRows.slice(0, MEASURED_ROWS),
    [coreRows]
  )

  // The leaf columns as TableCore draws them: each cell through its
  // column's own `cell`, measured from what it returns (no DOM, so the
  // server's first paint has the widths).
  // `table` is a new object every render (useTable spreads it), so the
  // columns key on which can sort, not on it: a parent re-rendering (a live
  // tick, typing) then re-measures nothing (table-core.tsx `cellPx`).
  const leaves = useMemo(() => flattenTanStackLeafColumns(columns), [columns])
  const sortableKey = leaves
    .filter(({ id }) => table.getColumn(id)?.getCanSort())
    .map(({ id }) => id)
    .join("\n")
  const numericKey = leaves
    .filter(({ id, column }) => {
      if (column.meta?.numeric !== undefined) return column.meta.numeric
      let sawNumber = false
      for (const row of measureRows) {
        const value = row.getValue(id)
        if (value === null || value === undefined) continue
        if (typeof value !== "number" || !Number.isFinite(value)) return false
        sawNumber = true
      }
      return sawNumber
    })
    .map(({ id }) => id)
    .join("\n")
  const coreColumns = useMemo<CoreColumn<Row<TableKit, TData>>[]>(() => {
    const sortable = new Set(sortableKey.split("\n"))
    const numeric = new Set(numericKey.split("\n"))
    return leaves.map(({ id, column }) => ({
      ...column.meta,
      id,
      header:
        typeof column.header === "string" ? column.header : column.meta?.label,
      sort: sortable.has(id) ? id : undefined,
      sortFirst:
        column.sortDescFirst === true
          ? "desc"
          : column.sortDescFirst === false
            ? "asc"
            : undefined,
      sortable: sortable.has(id),
      numeric: column.meta?.numeric ?? (numeric.has(id) ? true : undefined),
      hideable:
        column.meta?.hideable !== false && column.enableHiding !== false,
      cell: (row) => {
        const cell = row.getAllCellsByColumnId()[id]
        const def = cell?.column.columnDef.cell
        if (!cell) return null
        if (typeof def === "string") return def
        if (isPlainFunction(def)) {
          return (def as (context: unknown) => React.ReactNode)(
            cell.getContext()
          )
        }
        return <ColumnSlot render={def} context={cell.getContext()} />
      },
      read: (row) => {
        const cell = row.getAllCellsByColumnId()[id]
        const def = cell?.column.columnDef.cell
        if (typeof def === "string") return def
        if (!cell || !isPlainFunction(def)) return null
        return (def as (context: unknown) => React.ReactNode)(cell.getContext())
      },
      measure: (row) => {
        const cell = row.getAllCellsByColumnId()[id]
        const def = cell?.column.columnDef.cell
        if (typeof def === "string") return contentWidth(def)
        if (!cell || !isPlainFunction(def)) return null
        return contentWidth(
          (def as (context: unknown) => React.ReactNode)(cell.getContext())
        )
      },
    }))
  }, [leaves, sortableKey, numericKey])
  const heads: HeadCell[][] = table.getHeaderGroups().map((group) =>
    group.headers.map((header) => ({
      key: header.id,
      colId: header.column.id,
      layout: header.column.columnDef.meta ?? {},
      leaves: header
        .getLeafHeaders()
        .filter((leaf) => !leaf.subHeaders.length)
        .map((leaf) => leaf.column.id),
      placeholder: header.isPlaceholder,
      content: header.isPlaceholder ? null : typeof header.column.columnDef
          .header === "string" ? (
        header.column.columnDef.header
      ) : (
        <ColumnSlot
          render={header.column.columnDef.header}
          context={header.getContext()}
        />
      ),
      sorted: header.column.getIsSorted(),
      onSort:
        !header.isPlaceholder && header.column.getCanSort()
          ? header.column.getToggleSortingHandler()
          : undefined,
    }))
  )

  const rows = table.getRowModel().rows
  const firstRow = rows[0]?.original ?? null
  const firstRowKey = rows[0]?.id ?? null
  const onFirstRowChangeRef = useRef(onFirstRowChange)
  useIsomorphicLayoutEffect(() => {
    onFirstRowChangeRef.current = onFirstRowChange
  })
  useIsomorphicLayoutEffect(() => {
    onFirstRowChangeRef.current?.(firstRow)
  }, [firstRowKey, firstRow])
  const total = table.getFilteredRowModel().rows.length
  const { pageIndex } = effectivePagination
  // Rows went away under the current page (a poll, a delete), or the URL
  // names a page past the end: clamp before paint.
  const lastPage = Math.max(0, Math.ceil(total / safePageSize) - 1)
  const pastEnd = !filterChanged && !loading && pageIndex > lastPage
  useIsomorphicLayoutEffect(() => {
    if (pastEnd) setView({ pageIndex: lastPage })
  }, [pastEnd, lastPage, setView])
  // A client table knows every row the filter matches: "Select all N".
  const filteredRows = table.getFilteredRowModel().rows
  const allIds = useMemo(
    () => filteredRows.map((row) => row.id),
    [filteredRows]
  )
  const totalPages = Math.max(1, Math.ceil(total / safePageSize))
  const totalOne = props.selectionNoun?.one ?? "item"
  const totalOther = props.selectionNoun?.other ?? "items"
  const resolvedSummary =
    summary !== undefined
      ? summary
      : showTotal && total > 0
        ? (
            <>
              <span className="font-medium text-foreground">{num(total)}</span>{" "}
              {total === 1 ? totalOne : totalOther}
            </>
          )
        : null

  const hasPrevPage = table.getCanPreviousPage()
  const hasNextPage = table.getCanNextPage()
  const showPager = steady || hasPrevPage || hasNextPage

  return (
    <TableCore
      {...props}
      slot="data-table"
      columns={coreColumns}
      heads={heads}
      rows={rows}
      measureRows={measureRows}
      rowKey={rowId}
      original={rowOriginal}
      visibility={visibility}
      loading={loading}
      columnsKey={columnsKey}
      filters={filters}
      steady={steady}
      activeRowId={activeRowId ?? null}
      sort={sortToken(sorting)}
      onSortChange={(token) =>
        setView({ sorting: parseSort(token), pageIndex: 0 })
      }
      skeletonRows={skeletonRows ?? Math.min(safePageSize, 6)}
      selectAll={{ count: allIds.length, ids: () => allIds }}
      summary={!showPager ? resolvedSummary : null}
      pager={
        <Pager
          total={total}
          offset={pageIndex * safePageSize}
          count={rows.length}
          page={pageIndex + 1}
          pageSize={safePageSize}
          totalPages={totalPages}
          hasPrev={hasPrevPage}
          hasNext={hasNextPage}
          onPrev={() => table.previousPage()}
          onNext={() => table.nextPage()}
          onPageChange={(nextPage) => table.setPageIndex(nextPage - 1)}
          prevLabel="Previous"
          nextLabel="Next"
          summary={null}
          // A filtered list keeps its footer the same whatever is left.
          steady={steady}
          loading={loading}
        />
      }
      rowsPerPage={
        (showPageSize ??
        Boolean(
          steady ||
            total >
              Math.min(
                safePageSize,
                ...(pageSizeOptions.length ? pageSizeOptions : [safePageSize])
              )
        )) ? (
          <PageSizeSelect
            value={safePageSize}
            onChange={handlePageSizeChange}
            options={pageSizeOptions}
          />
        ) : null
      }
    />
  )
}

const rowId = (row: { id: string }) => row.id
const rowOriginal = <TData,>(row: { original: TData }) => row.original
