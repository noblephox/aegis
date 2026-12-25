"use client"

import {
  Children,
  Fragment,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { ListChecksIcon } from "lucide-react"

import { BulkBar, tableHome } from "@/components/kit/bulk-bar"
import { useAshy } from "@/components/kit/ashy-context"
import {
  contentWidth,
  keptWidth,
  measuringAt,
} from "@/components/kit/cell-width"
import {
  SortSelect,
  hasOrder,
  ColumnsContextMenu,
  TableFooter,
  TableStrip,
  type ColumnsMenuPoint,
} from "@/components/kit/columns-menu"
import { cutTextTitles, titleWhenCut } from "@/components/kit/cut-text"
import { nodeText } from "@/components/kit/fact-line"
import { Meter, MeterStack } from "@/components/kit/meter"
import { NameLine } from "@/components/kit/name-line"
import { PhoneRow, PhoneRowSkeleton } from "@/components/kit/phone-row"
import { RowAction, RowLink } from "@/components/kit/row-link"
import {
  RowSelectContext,
  SelectCell,
  SelectGlide,
  SelectHead,
  SelectRowCheckbox,
  useSelectColumn,
} from "@/components/kit/row-select"
import { SortHead } from "@/components/kit/sort-head"
import { StatusBadge } from "@/components/kit/status-badge"
import { RelativeTime, Time } from "@/components/kit/time"
import {
  buildColumnWidthCss,
  buildTableBudgetCss,
  columnCellPx,
  columnHeadPx,
  FIT_WIDTH,
  MAX_FIT_PX,
  columnHeadStyle,
  columnWrapContentClass,
  parseLegacyResponsiveVisibility,
  parseWidthClassPx,
  tableColClass,
  tableColumnClass,
  tableHeadClass,
  type ColumnBudgetItem,
  type ColumnLayout,
  type ListColumn,
} from "@/components/kit/table-columns"
import { Tag } from "@/components/kit/tag"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TABLE_CARD } from "@/components/kit/layout"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { ColumnVisibility } from "@/hooks/use-column-visibility"
import {
  useColumnWidthsSeen,
  useFirstColumnWidths,
} from "@/hooks/use-column-widths-seen"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useKept } from "@/hooks/use-kept"
import { usePendingPhase } from "@/hooks/use-pending-phase"
import { useTableColumnBudget } from "@/hooks/use-table-column-budget"
import type { RowSelection } from "@/hooks/use-row-selection"
import { num, type Noun } from "@/lib/format"
import { isListWide, subscribeListTurn } from "@/lib/list-turn"
import { withMinDuration } from "@/lib/min-duration"
import { safeHref } from "@/lib/safe-href"
import { offPage, type BulkContext } from "@/lib/selection"
import { DEFAULT_SORT, sortOption, type SortOption } from "@/lib/sort-options"
import { cn } from "@/lib/utils"

/**
 * What `ListTable` and `DataTable` take alike: rows that open, Select Mode,
 * the columns menu, filters above, the phone list. Each adds where its rows,
 * sort and pages come from.
 */
export type TableProps<T> = {
  /** The table's accessible name. */
  label?: string
  /** On the root (`data-slot="list-table"` / `"data-table"`): find it for `tableHome` / `returnFocus`. */
  id?: string
  /** Makes each row open this URL as a whole (a link over the row). */
  rowHref?: (row: T) => string
  /** Drawer/dialog row opener (accessible stretched `<button>` sibling to `rowHref`). */
  onRowOpen?: (row: T) => void
  /** The row whose details are open (matching the row id): `aria-current` on its button, no fill. */
  activeRowId?: string | null
  /** The row link/button's accessible name ("Open invoice 2041"); default "Open row". */
  rowLabel?: (row: T) => string
  /** Handlers for each row (table row and phone item), e.g. `rowMenuOpeners(...)`. */
  rowEvents?: (
    row: T
  ) => Pick<React.HTMLAttributes<HTMLElement>, "onContextMenu" | "onKeyDown">
  /** The request is running (no delay of your own). First load: skeleton rows. After that what stands
   *  here, rows or the empty message, stays as it is, and dims once the answer takes longer than 150ms. */
  loading?: boolean
  /** A quiet refresh runs that nobody asked for (`polling` of usePoll, useLive): `aria-busy` only,
   *  nothing dims. */
  polling?: boolean
  empty: React.ReactNode
  /**
   * Below `sm`, a list of two-line rows in place of the table. Without it
   * the kit builds each row (a `PhoneRow`) from the columns: the name column,
   * its StatusBadge at the right, the other priority 1-2 columns as one
   * muted line, the row menu at the end. When the columns do not say it
   * well, return a `PhoneRow` of your own. A table never scrolls sideways.
   */
  mobileRow?: (row: T) => React.ReactNode
  /**
   * The phone Sort select's choices (sort values, e.g. "-sessions"). Omitted,
   * built from the table's sortable columns; pass `[]` to hide it.
   */
  sortOptions?: SortOption[]
  /** Row density: `"default"` (44px rows, 36px head) or `"compact"` (36px rows, 32px head via `.table-dense`, suited to tables inside cards and dialogs). */
  density?: "default" | "compact"
  /** Rows contain stacked lines (`py-2.5` vertical breathing room on data cells, including with `alignTop`; preserves dense, select, and menu cell padding). */
  multiline?: boolean
  /** Opt-in top alignment (`align-top`, `leading-6`, and `data-multiline`) for multi-paragraph prose tables (default stays `align-middle`). */
  alignTop?: boolean
  /** Use `table-fixed` for strict non-scrollable viewport budget (auto-enabled when columns use `wrap`/`priority`/`width`). */
  fixedLayout?: boolean
  /** Override the number of loading skeleton rows (defaults to 6 in `ListTable`, `Math.min(pageSize, 6)` in `DataTable`). */
  skeletonRows?: number
  /** The skeleton bar inside each skeleton row: give it the loaded row's
   *  content height (`h-6` = a 44px row; two-line rows `h-9`). */
  skeletonClassName?: string
  /** Text lines in each mobile loading skeleton row (default 2, matching `SkeletonTable`). */
  mobileSkeletonLines?: number
  /** Remember column visibility under this key (enables header `ColumnsContextMenu` and footer reset/keyboard controls). */
  columnsKey?: string
  /** Hidden until the reader shows them. */
  defaultHidden?: readonly string[]
  /** Above the table (`TableStrip`): a FilterBar. It stays when no
   *  rows match, so the filters that emptied the table can be cleared. */
  filters?: React.ReactNode
  /** The footer stays when no rows are left. On with `filters`; set it where
   *  the filters stand outside the table. */
  steady?: boolean
  selection?: RowSelection
  /**
   * - `"toggle"` (default): Normal mode has clickable rows with no checkboxes;
   *   right-clicking a row, pressing `Shift+F10` / `ContextMenu` on a row, or
   *   activating the keyboard/touch Select trigger in `TableFooter` enters
   *   Select Mode (reveals checkboxes, switches row click to toggle selection,
   *   tightens wrapped cells to single-line truncation, and opens the
   *   floating BulkBar with `Done`).
   * - `"always"`: the checkbox column is always there; the BulkBar opens
   *   once a row is ticked.
   */
  selectionMode?: "toggle" | "always"
  /** Controlled Select Mode state (when `selectionMode="toggle"`). */
  selectMode?: boolean
  onSelectModeChange?: (active: boolean) => void
  /** The BulkBar's actions for the selected ids. */
  bulkActions?: (
    ids: readonly string[],
    /** `offPage`: the selected ids not on this page (name them in the confirm). */
    context: BulkContext
  ) => React.ReactNode
  /** A bulk action is running (`useBulkRunner().busy`): the bar is busy. */
  bulkBusy?: boolean
  /** "3 items selected": "item", or `{ one: "policy", other: "policies" }`
   *  where an s does not make the plural. `bulkResult` takes the same. */
  selectionNoun?: Noun
  /** The row checkbox's name ("Select invoice 2041"); default "Select "
   *  and the text of the row's name column (`rowName`), else "Select row". */
  selectLabel?: (row: T) => string
  className?: string
}

/** A column as the core draws it: a `ListColumn` over the rows it is handed. */
export type CoreColumn<R> = ListColumn<R> & {
  /** The head is a sort button (its width counts the arrow). */
  sortable?: boolean
  /** The cell's elements to read, not draw (its StatusBadge, its name's
   *  text, how wide it is): `cell` when that wraps them in a component.
   *  undefined: they can't be known. Default: `cell`. */
  read?: (row: R, ctx: { index: number }) => React.ReactNode
}

/** One head cell; a group's head spans the leaves of it that show. */
export type HeadCell = {
  key: string
  colId: string
  layout: ColumnLayout
  leaves: readonly string[]
  placeholder?: boolean
  content: React.ReactNode
  sorted?: "asc" | "desc" | false | null
  onSort?: (event: React.MouseEvent<HTMLButtonElement>) => void
}

// On SSR the viewport width is unknown: returning `null` renders both the
// `max-sm:hidden` desktop table and `sm:hidden` phone rows so mobile SSR paints
// real rows (matching `SkeletonTable`) with zero hydration mismatch, then
// immediately unmounts the inactive branch post-hydration. From then on CSS hides
// neither: at 640px it would hide the one before React has drawn the other, and
// a page with no rows for that moment loses its place (lib/list-turn.ts).
const getSmServerSnapshot = (): boolean | null => null

const HIDDEN_TOKEN = /(^|\s)hidden(\s|$)/

/** Whether a column's className hides it at some width (`hidden md:table-cell`). */
export function hiddenByWidth(className: string | undefined) {
  return HIDDEN_TOKEN.test(className ?? "")
}

type NameLineElement = React.ReactElement<React.ComponentProps<typeof NameLine>>

const isStatusCell = (node: React.ReactNode) =>
  isValidElement(node) && node.type === StatusBadge

const isTagCell = (node: React.ReactNode) =>
  isValidElement(node) && node.type === Tag

const isTimeCell = (node: React.ReactNode): boolean => {
  if (!isValidElement(node)) return false
  if (node.type === Time || node.type === RelativeTime) return true
  const children = (node.props as { children?: React.ReactNode }).children
  if (node.type === Fragment || typeof node.type === "string") {
    return Children.toArray(children).some(isTimeCell)
  }
  return false
}

/**
 * Compact inline summary for `<Meter>` / `<MeterStack>` inside `PhoneRow`'s
 * single-line metadata strip so stacked visual bars never inflate phone rows.
 * A stack gives a list: each of its meters is a fact of its own.
 */
function phoneMeterSummary(node: React.ReactNode): React.ReactNode | null {
  if (!isValidElement(node)) return null
  if (node.type === Meter) {
    const { label, value, max, format, warnAt, dangerAt } =
      node.props as React.ComponentProps<typeof Meter>
    const inlineValue = format
      ? format(value)
      : max === 100
        ? `${num(Math.round((value / max) * 100))}%`
        : `${num(value)}/${num(max)}`
    const ratio = max > 0 ? value / max : 0
    const critical = dangerAt !== undefined && ratio >= dangerAt
    const hot = !critical && warnAt !== undefined && ratio >= warnAt
    return (
      <span className="tabular-nums">
        {label ? <>{label} </> : null}
        <span
          className={
            critical
              ? "font-medium text-danger-label"
              : hot
                ? "font-medium text-warn-label"
                : undefined
          }
        >
          {inlineValue}
        </span>
        {critical || hot ? (
          <span className="sr-only select-none">
            {critical ? ", critical" : ", high"}
          </span>
        ) : null}
      </span>
    )
  }
  if (node.type === MeterStack) {
    const { children } = node.props as React.ComponentProps<typeof MeterStack>
    const parts = Children.toArray(children)
      .map((child) => phoneMeterSummary(child))
      .filter((part): part is React.ReactNode => part !== null)
    if (!parts.length) return null
    return parts
  }
  return null
}

/** A column's cell in one row: what it draws, and its elements to read. */
type CellOf<R> = {
  column: CoreColumn<R>
  content: React.ReactNode
  read: React.ReactNode
}

function cellsOf<R>(columns: CoreColumn<R>[], row: R, index: number) {
  return columns.map((column): CellOf<R> => {
    const content = column.cell(row, { index })
    return {
      column,
      content,
      read: column.read ? column.read(row, { index }) : content,
    }
  })
}

/**
 * The row's name cell: the first column the reader can't hide
 * (`hideable: false`) that isn't a StatusBadge or the menu, else the first
 * such column.
 */
function nameCell<R>(cells: CellOf<R>[]) {
  const named = cells.filter(
    (c) =>
      c.column.cellKind !== "menu" &&
      !isStatusCell(c.read) &&
      nodeText(c.read).trim()
  )
  return named.find((c) => c.column.hideable === false) ?? named[0]
}

export type { SortOption }

/**
 * Default phone Sort choices built from a table's sortable columns when a
 * screen passes no `sortOptions`: each column contributes both directions
 * from its header text, named by what comes first (`sortOption`: a figure's
 * "(highest)", a time's "(newest)" also when `sortFirst: "desc"` is set on a
 * column that is not a number).
 */
export function defaultSortOptions<R>(
  columns: readonly CoreColumn<R>[],
  options: { includeDefault?: boolean; rows?: readonly R[] } = {}
): SortOption[] {
  const seen = new Set<string>()
  const built: SortOption[] = []
  const sampleRows = options.rows?.slice(0, 5)
  for (const column of columns) {
    if (!column.sortable) continue
    const field = column.sort ?? column.id
    if (!field || seen.has(field)) continue
    const label = (
      column.label ??
      (typeof column.header === "string"
        ? column.header
        : nodeText(column.header))
    ).trim()
    if (!label) continue
    seen.add(field)
    const isTimeColumn =
      column.numeric === undefined &&
      column.align === "end" &&
      Boolean(
        sampleRows?.some((row, index) =>
          isTimeCell(
            column.read
              ? column.read(row, { index })
              : column.cell(row, { index })
          )
        )
      )
    const numeric = column.numeric ?? (column.align === "end" && !isTimeColumn)
    const descFirst =
      column.sortFirst === "desc" || (numeric && column.sortFirst !== "asc")
    const kind = numeric
      ? "number"
      : column.sortFirst === "desc" || isTimeColumn
        ? "time"
        : "text"
    const asc = sortOption(field, label, kind)
    const desc = sortOption(`-${field}`, label, kind)
    if (descFirst) built.push(desc, asc)
    else built.push(asc, desc)
  }
  if (built.length === 0) return []
  return options.includeDefault ? [DEFAULT_SORT, ...built] : built
}

/** "Select alert-router": the checkbox named after the row's name column. */
export function rowName<R>(columns: CoreColumn<R>[], row: R, index: number) {
  const cell = nameCell(cellsOf(columns, row, index))
  return cell ? nodeText(cell.read).trim() : ""
}

/**
 * The phone row a table without `mobileRow` gets, from its columns: the
 * name, its StatusBadge at the right; under them, one muted line of the
 * other columns that show from a narrow table (priority 1-2, the most
 * needed first; a figure carries its head: "Health 99.2%"). A fact that
 * does not fit on that line is left out whole; only the first is ever cut.
 * The row menu is at the end. Columns hidden by the reader or by width stay out. Beside a
 * status, a narrow row (28rem, as in EntityRow) drops the name's descriptive
 * tag; a dashed one ("Paused") says something the status doesn't and stays.
 */
function ColumnsPhoneRow<R>({
  columns,
  row,
  index,
}: {
  columns: CoreColumn<R>[]
  row: R
  index: number
}) {
  const cells = cellsOf(
    columns.filter((column) => !hiddenByWidth(column.className)),
    row,
    index
  )
  const name = nameCell(cells)
  const status = cells.find((c) => c !== name && isStatusCell(c.read))
  const menu = cells.find((c) => c.column.cellKind === "menu")
  const rest = cells
    .filter(
      (c) =>
        c !== name &&
        c !== status &&
        c !== menu &&
        (c.column.priority ?? 1) <= 2 &&
        c.content !== null &&
        c.content !== undefined &&
        c.content !== false &&
        c.content !== ""
    )
    .sort((a, b) => (a.column.priority ?? 1) - (b.column.priority ?? 1))
  const facts = rest.flatMap((c): React.ReactNode[] => {
    const meters = phoneMeterSummary(c.read)
    if (meters) return Children.toArray(meters)
    const head =
      c.column.align === "end" && typeof c.column.header === "string"
        ? c.column.header
        : ""
    if (!head) return [isTagCell(c.read) ? c.read : c.content]
    return [
      <Fragment key={c.column.id}>
        <span>{head} </span>
        {c.content}
      </Fragment>,
    ]
  })
  const nameText = name ? nodeText(name.read) || undefined : undefined
  return (
    <PhoneRow
      name={
        <div
          className={cn(
            "flex min-w-0 [&>*]:min-w-0",
            // As high as its text, like the name a `mobileRow` gives.
            "[&_.cell-line]:min-h-5 [&_.cell-line]:leading-5 [&_.cell-line>span>.h-6]:h-5",
            status &&
              "@max-[28rem]/row:[&_[data-slot=name-line]>[data-slot=tag]:not(.border-transparent)]:hidden"
          )}
        >
          {name ? (
            isValidElement(name.read) && name.read.type === NameLine ? (
              // One line on a phone: a name that wraps in a wide table
              // truncates here (the row's height stays the list's).
              cloneElement(name.read as NameLineElement, { wrap: false })
            ) : (
              <div
                data-cut-text={nameText}
                onPointerEnter={titleWhenCut(nameText)}
                className="min-w-0 truncate [&_.cell-line>*:not([data-slot=badge]):not([data-slot=tag]):not([data-slot=row-menu])]:min-w-0 [&_.cell-line>*:not([data-slot=badge]):not([data-slot=tag]):not([data-slot=row-menu])]:truncate"
              >
                {name.content}
              </div>
            )
          ) : null}
        </div>
      }
      badge={status?.content}
      facts={facts}
      menu={menu?.content}
    />
  )
}

/** The ring of the focused table, inside its card's rounded edge and over the
 *  rows, as the phone list draws its own. */
const TABLE_RING =
  "relative has-[table[data-table-home]:focus-visible]:before:pointer-events-none has-[table[data-table-home]:focus-visible]:before:absolute has-[table[data-table-home]:focus-visible]:before:inset-0 has-[table[data-table-home]:focus-visible]:before:z-1 has-[table[data-table-home]:focus-visible]:before:rounded-[inherit] has-[table[data-table-home]:focus-visible]:before:ring-2 has-[table[data-table-home]:focus-visible]:before:ring-ring has-[table[data-table-home]:focus-visible]:before:content-[''] has-[table[data-table-home]:focus-visible]:before:ring-inset"

/** What stands while its replacement is asked for. The fade is only on the way
 *  in: with the class gone, the new rows are there in full at once. */
export const DIMMED =
  "opacity-60 transition-opacity duration-150 ease-out dark:opacity-50"

/**
 * The one table under `ListTable` and `DataTable`. The wrappers hand it the
 * page of rows, the heads (with their sort) and the footer's pager; where
 * sorting and paging happen is theirs. Everything else is here, once:
 *
 * - Columns: one model (`ColumnLayout`), widths from the head and the widest
 *   cell worked out without the DOM (first paint has them), the column budget
 *   (`useTableColumnBudget`), heads (`SortHead`) and cells.
 * - Rows with `rowHref` open as a whole (docs/DESIGN_GUIDELINES.md › Rows
 *   that open): `row-host` plus a `RowLink` stretched over the row, named by
 *   `rowLabel`; `onRowOpen` puts a button there instead. Tab stops on each
 *   row, ↑/↓ move between rows, ⌘/Ctrl/middle-click open a new tab; chips
 *   and buttons in the cells keep their own click. `activeRowId` marks the
 *   inspected row. Rows without a target don't light up.
 * - `selection` enables Select Mode: right-click or `Shift+F10` /
 *   `ContextMenu` on a row, the row menu's "Select" (added by the kit), or the
 *   keyboard/touch Select trigger in `TableFooter`. It shows the checkbox
 *   column (and a checkbox on each phone row) and opens the floating BulkBar
 *   with `bulkActions` and `Done`; nothing above the table moves. With a
 *   `RowMenu` in the row, right-click opens that. Esc in the table or the bar
 *   leaves Select Mode or clears the selection; a filter change that clears
 *   it says so.
 * - `columnsKey` enables `ColumnsContextMenu` (right-click or `Shift+F10` on
 *   the header, or the Columns trigger in `TableFooter`) and remembers it.
 * - `mobileRow` replaces the table below `sm` with a list of two-line rows
 *   (column controls hide there), with a Sort select from `sortOptions`.
 * - Above (`TableStrip`): strictly `filters`. Below (`TableFooter`): summary
 *   and column-reset pill on the left, the pager centred, rows per page right.
 * - The table (and the phone list) is focusable with tabIndex -1
 *   (`data-table-home`): where focus goes when a control in it vanishes.
 */
export function TableCore<T, R>({
  slot,
  label,
  id,
  columns,
  heads,
  rows,
  measureRows = rows,
  total = rows.length,
  searched,
  rowKey,
  original,
  visibility,
  rowHref,
  onRowOpen,
  activeRowId,
  rowLabel,
  rowEvents,
  loading = false,
  polling = false,
  empty,
  mobileRow,
  sortOptions,
  sort,
  defaultSort = "none",
  onSortChange,
  density = "default",
  multiline = false,
  alignTop = false,
  fixedLayout,
  skeletonRows,
  skeletonClassName = "h-6",
  mobileSkeletonLines = 2,
  columnsKey,
  filters,
  steady = Boolean(filters),
  pager,
  rowsPerPage,
  summary,
  selection,
  selectionMode = "toggle",
  selectMode: controlledSelectMode,
  onSelectModeChange,
  selectAll,
  selectToggleLabel,
  bulkActions,
  bulkBusy = false,
  selectionNoun,
  selectLabel,
  className,
}: Omit<TableProps<T>, "defaultHidden"> & {
  slot: "list-table" | "data-table"
  /** Every leaf column; the hidden ones are left out here. */
  columns: CoreColumn<R>[]
  heads: HeadCell[][]
  rows: R[]
  /** The rows the column widths are worked out from (default: `rows`). */
  measureRows?: R[]
  /** Rows on every page (default: this page's). */
  total?: number
  /** The wrapper's own search text is set (`DataTable` `globalFilter`). */
  searched?: boolean
  rowKey: (row: R) => string
  original: (row: R) => T
  visibility: ColumnVisibility
  /** The current sort, for the phone Sort select. */
  sort?: string
  /** The order the list opens with; nobody chose it, so nothing shows it as set. */
  defaultSort?: string
  onSortChange?: (sort: string) => void
  skeletonRows: number
  pager?: React.ReactNode
  rowsPerPage?: React.ReactNode
  summary?: React.ReactNode
  selectAll?: {
    count: number
    ids: (
      signal?: AbortSignal
    ) => readonly string[] | Promise<readonly string[]>
  }
  selectToggleLabel?: string
}) {
  const [uncontrolledSelectMode, setUncontrolledSelectMode] = useState(false)
  const [headerMenu, setHeaderMenu] = useState<
    (ColumnsMenuPoint & { fromFooter?: boolean }) | null
  >(null)
  const viewport = useSyncExternalStore(
    subscribeListTurn,
    isListWide,
    getSmServerSnapshot
  )
  // Below `sm` every table is a list of phone rows (its own `mobileRow`,
  // else built from the columns): never a table scrolling sideways.
  // During SSR (`viewport === null`), both CSS-switched branches render so
  // mobile receives real rows on first paint; post-hydration only the active
  // branch stays mounted.
  const showDesktopTable = viewport !== false
  const showMobileList = viewport !== true
  if (viewport === false && headerMenu) setHeaderMenu(null)
  const isSelectModeControlled = controlledSelectMode !== undefined
  const selectModeActive = isSelectModeControlled
    ? controlledSelectMode
    : uncontrolledSelectMode
  const setSelectMode = useCallback(
    (next: boolean) => {
      if (!isSelectModeControlled) setUncontrolledSelectMode(next)
      onSelectModeChange?.(next)
    },
    [isSelectModeControlled, onSelectModeChange]
  )

  const select = useSelectColumn(
    Boolean(selection && (selectionMode === "always" || selectModeActive)),
    selectionMode === "toggle"
  )
  const alwaysSelectColumn = Boolean(selection && selectionMode === "always")
  const showSelectColumn = Boolean(selection && select.mounted)
  const inSelectMode = Boolean(
    selection && selectionMode === "toggle" && selectModeActive
  )
  const root = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const pendingSelectFocusRowRef = useRef<HTMLElement | null>(null)
  const selectAllReqRef = useRef<{
    seq: number
    controller: AbortController | null
  }>({ seq: 0, controller: null })
  // The ids of "Select all N" are on their way: the bar shows it, and its
  // actions wait, so none runs on the selection from before.
  const [selectingAll, setSelectingAll] = useState(false)

  const cancelSelectAll = useCallback(() => {
    selectAllReqRef.current.seq += 1
    selectAllReqRef.current.controller?.abort()
    selectAllReqRef.current.controller = null
    setSelectingAll(false)
  }, [])

  const selectionVersion = selection?.version
  const selectionClearedByReset = selection?.clearedByReset
  useIsomorphicLayoutEffect(() => {
    cancelSelectAll()
  }, [selectionVersion, selectionClearedByReset, cancelSelectAll])

  useIsomorphicLayoutEffect(() => {
    if (selectionMode === "toggle" && !selectModeActive) {
      cancelSelectAll()
    }
  }, [selectionMode, selectModeActive, cancelSelectAll])

  useEffect(() => cancelSelectAll, [cancelSelectAll])

  useIsomorphicLayoutEffect(() => {
    if (!inSelectMode) {
      pendingSelectFocusRowRef.current = null
      return
    }
    const rowEl = pendingSelectFocusRowRef.current
    if (!rowEl) return
    pendingSelectFocusRowRef.current = null
    if (rowEl.isConnected) {
      rowEl
        .querySelector<HTMLElement>("[data-row-select]")
        ?.focus({ preventScroll: true })
    }
  }, [inSelectMode])

  const exitSelectMode = useCallback(() => {
    cancelSelectAll()
    pendingSelectFocusRowRef.current = null
    const prev =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const hadFocusInTable = Boolean(
      prev &&
      (root.current?.contains(prev) || prev.closest('[data-slot="bulk-bar"]'))
    )
    selection?.clear()
    setSelectMode(false)
    if (hadFocusInTable) {
      window.setTimeout(() => {
        const active = document.activeElement
        const lost =
          !active ||
          active === document.body ||
          !(active instanceof HTMLElement) ||
          !active.isConnected ||
          Boolean(active.closest('[inert],[aria-hidden="true"]'))
        if (lost) {
          tableHome(root.current)?.focus({ preventScroll: true })
        }
      }, 0)
    }
  }, [cancelSelectAll, selection, setSelectMode])

  const hasActiveSelection = Boolean(
    inSelectMode || (selection && selection.count > 0)
  )

  useEffect(() => {
    if (!hasActiveSelection) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || headerMenu) return
      const target = event.target as HTMLElement | null
      if (
        target?.closest(
          "input,textarea,[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-slot=popover-content],[data-slot=select-content],[data-slot=combobox-content]"
        ) ||
        document.querySelector(
          '[data-slot="popover-content"][data-open],[data-slot="select-content"][data-open],[data-slot="combobox-content"][data-open],[data-slot="dropdown-menu-content"][data-open],[data-slot="tooltip-content"][data-open],[role="dialog"]:not([data-slot="toast"]),[role="alertdialog"]:not([data-slot="toast"])'
        )
      ) {
        return
      }
      if (
        !inSelectMode &&
        target &&
        !root.current?.contains(target) &&
        !target.closest('[data-slot="bulk-bar"]')
      ) {
        return
      }
      event.preventDefault()
      if (inSelectMode) exitSelectMode()
      else selection?.clear()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [hasActiveSelection, headerMenu, inSelectMode, exitSelectMode, selection])

  // Entering Select Mode opens the floating BulkBar over the bottom of the
  // viewport: if the currently focused control inside the table (e.g. the
  // footer Select trigger) sits behind it, scroll the page clear as the
  // bottom clearance opens so focus is never obscured (WCAG 2.4.11).
  useEffect(() => {
    if (!inSelectMode) return
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.current?.contains(active))
      return
    const scroller = closestScroller(active)
    if (!scroller) return
    let frame = 0
    let timer = 0
    const nudge = () => {
      if (!active.isConnected || document.activeElement !== active) return
      const bar = document.querySelector<HTMLElement>(
        '[data-slot="bulk-bar"][data-state="open"]'
      )
      if (!bar || bar.contains(active)) return
      const b = bar.getBoundingClientRect()
      const r = active.getBoundingClientRect()
      const over = r.bottom - (b.top - 8)
      if (
        over <= 0 ||
        r.top >= b.bottom ||
        r.right <= b.left ||
        r.left >= b.right
      ) {
        return
      }
      scroller.scrollBy({ top: over })
    }
    const onEnd = (event: TransitionEvent) => {
      if (event.propertyName === "padding-bottom") nudge()
    }
    scroller.addEventListener("transitionend", onEnd)
    const started = performance.now()
    const tick = () => {
      nudge()
      if (performance.now() - started < 220) {
        frame = requestAnimationFrame(tick)
      }
    }
    frame = requestAnimationFrame(tick)
    timer = window.setTimeout(nudge, 240)
    return () => {
      scroller.removeEventListener("transitionend", onEnd)
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [inSelectMode])

  const shown = useMemo(
    () => columns.filter((column) => !visibility.hidden.has(column.id)),
    [columns, visibility.hidden]
  )
  const pageIds = useMemo(() => rows.map(rowKey), [rows, rowKey])
  // Selected rows out of sight (other pages): counted in the BulkBar and
  // handed to bulkActions, so the confirm can say the action reaches them.
  const offPageIds = selection ? offPage(selection.ids, pageIds) : []
  // Data-supplied: a row whose href is off-site or malformed stays unlinked.
  const hrefs = rows.map((row) =>
    rowHref ? safeHref(rowHref(original(row))) : undefined
  )
  // Hold initial skeleton once revealed (>= 150ms) so responses landing right
  // after reveal dwell calmly instead of flashing for a few frames.
  // `measureRows` are there before the browser's own filters: with some of
  // them the message is about those filters, and waits for no answer.
  const waiting = loading && rows.length === 0 && measureRows.length === 0
  // The message belongs to the answer on screen: it stays, word for word, until
  // the next one. None yet, or rows taken away: a list's first load.
  const message = useKept<React.ReactNode>(
    rows.length > 0 || waiting ? null : (empty ?? ""),
    waiting
  )
  const initialLoading = waiting && message === null
  const skeletonHold = usePendingPhase(initialLoading, {
    delayMs: 150,
    minVisibleMs: 400,
    fadeOutMs: 0,
  }).show
  const showSkeleton = initialLoading || skeletonHold
  // What an answer will replace is dimmed once that takes longer than 150ms, and
  // only until then: the new rows stand in full at once, with no hold and no
  // fade. aria-busy tells of the request from its first moment.
  const refreshing = loading && !showSkeleton
  const refreshSlow = usePendingPhase(refreshing, {
    delayMs: 150,
    minVisibleMs: 0,
  }).show
  const dim = refreshing && refreshSlow && DIMMED
  // An empty result is a message, not a table with no rows under a header.
  const showHeader = showSkeleton || rows.length > 0
  const useFixedLayout =
    fixedLayout ??
    shown.some((c) =>
      Boolean(c.wrap || c.width || c.priority || c.minWidth || c.grow)
    )
  const hasBudgetRules =
    useFixedLayout ||
    shown.some((c) => {
      const legacy = parseLegacyResponsiveVisibility(c.className)
      return Boolean(
        c.priority ||
        c.minWidth ||
        legacy.viewportMinPx !== null ||
        legacy.containerMinPx !== null ||
        legacy.alwaysHidden
      )
    })
  // What the columns hold, worked out from the elements: no DOM, so the
  // server's first paint has the widths (table-columns.ts).
  // Times are shaped against the panel's server `now` (fixed for the page,
  // unlike useNow's ticking clock), so a minute passing re-measures nothing.
  const panelNow = useAshy().now
  const lockedWidthIds = useMemo(
    () =>
      new Set(
        shown
          .filter(
            (c) =>
              Boolean(c.wrap) ||
              (!c.width && parseWidthClassPx(c.className) === null)
          )
          .flatMap((c) => [c.id, `keep:${c.id}`])
      ),
    [shown]
  )
  // `<id>` is a column's widest cell, `keep:<id>` its widest identifier or chip.
  const widestNow = useMemo(() => {
    const widest: Record<string, number> = {}
    if (!useFixedLayout) return widest
    measuringAt(panelNow, () =>
      shown.forEach((c, at) => {
        if (!measureRows.length || c.cellKind === "menu") return
        const mayCut = lockedWidthIds.has(c.id)
        const edge = {
          left: at === 0 && !alwaysSelectColumn,
          right: at === shown.length - 1,
        }
        let width = 0
        let kept = 0
        for (let index = 0; index < measureRows.length; index++) {
          const row = measureRows[index]
          const node = (c.read ?? c.cell)(row, { index })
          const cell = node === undefined ? null : contentWidth(node)
          if (cell === null) return
          width = Math.max(width, cell)
          if (!mayCut) continue
          const whole = c.width === FIT_WIDTH ? cell : keptWidth(node)
          if (whole > kept && columnCellPx(whole, edge) <= MAX_FIT_PX)
            kept = whole
        }
        widest[c.id] = columnCellPx(width, edge)
        if (kept > 0) widest[`keep:${c.id}`] = columnCellPx(kept, edge)
      })
    )
    return widest
  }, [
    measureRows,
    shown,
    useFixedLayout,
    panelNow,
    alwaysSelectColumn,
    lockedWidthIds,
  ])
  const cellPx = useColumnWidthsSeen(widestNow, lockedWidthIds)
  // Which columns show is settled with the first rows: a page, a filter or a
  // live row that is wider may widen a column, never drop one.
  const settledPx = useFirstColumnWidths(widestNow)
  // Until the first rows, which columns fit is a guess: the head stays an empty
  // line, as in SkeletonTable, so none is shown and taken away.
  const noRowsYet =
    useFixedLayout && !measureRows.length && !Object.keys(cellPx).length
  const budgetItems = useMemo<ColumnBudgetItem[]>(
    () =>
      shown.map((c, at) => {
        const headWidth = contentWidth(c.header, { size: 12, medium: true })
        return {
          id: c.id,
          priority: c.priority,
          width: c.width,
          minWidth: c.minWidth,
          className: c.className,
          hideable: c.hideable,
          cellKind: c.cellKind,
          wrap: c.wrap,
          grow: c.grow,
          headPx:
            headWidth === null
              ? undefined
              : columnHeadPx(headWidth, {
                  sortable: c.sortable,
                  leftEdge: at === 0,
                  rightEdge: at === shown.length - 1,
                }),
          cellPx: cellPx[c.id],
          settledPx: settledPx[c.id],
          settledKeepPx:
            settledPx[c.id] === undefined
              ? undefined
              : (settledPx[`keep:${c.id}`] ?? 0),
          blind: !useFixedLayout,
          keepPx: cellPx[`keep:${c.id}`],
        }
      }),
    [shown, cellPx, settledPx, useFixedLayout]
  )
  const budgetScopeId = useId()
  const selectColumn = Boolean(selection)
  const budget = useTableColumnBudget(surfaceRef, budgetItems, {
    selectColumn,
    enabled: hasBudgetRules && showDesktopTable,
  })
  const hiddenIds = budget.measured ? budget.hiddenIds : undefined
  const budgetCss = useMemo(
    () =>
      (useFixedLayout
        ? buildColumnWidthCss(budgetScopeId, budgetItems, {
            rootFontPx: budget.rootFontPx,
            selectColumn,
            hiddenIds,
          })
        : "") +
      (hasBudgetRules && !hiddenIds
        ? buildTableBudgetCss(budgetScopeId, budgetItems, { selectColumn })
        : ""),
    [
      useFixedLayout,
      hasBudgetRules,
      hiddenIds,
      budget.rootFontPx,
      budgetScopeId,
      budgetItems,
      selectColumn,
    ]
  )
  // The columns the table has no room for stay out of the DOM.
  const fits = (colId: string) =>
    !visibility.hidden.has(colId) && !hiddenIds?.has(colId)
  const renderedColumns = useMemo(
    () => (hiddenIds ? shown.filter((c) => !hiddenIds.has(c.id)) : shown),
    [hiddenIds, shown]
  )
  const selectClampActive = inSelectMode || select.leaving
  const preSelectRef = useRef<{
    width: number
    rows: Map<HTMLElement, { lines: number; height: number }>
  } | null>(null)
  useIsomorphicLayoutEffect(() => {
    const surface = surfaceRef.current
    const table = surface?.querySelector<HTMLTableElement>(
      'table[data-slot="table"]'
    )
    if (!surface || !table) return
    const wraps = Array.from(
      table.querySelectorAll<HTMLElement>(
        '[data-cell-wrap="clamp-2"], [data-cell-wrap="wrap"]'
      )
    )
    const clampTarget = (el: HTMLElement) =>
      el
        .querySelector<HTMLElement>(":scope > .cell-line")
        ?.querySelector<HTMLElement>(
          ':scope > :not([data-slot="badge"]):not([data-slot="tag"]):not([data-slot="row-menu"]):not(svg)'
        ) ?? el

    const measureCurrent = () => {
      const measurements: {
        el: HTMLElement
        target: HTMLElement
        lines: number
        height: number
      }[] = []
      for (const el of wraps) {
        const target = clampTarget(el)
        const cs = getComputedStyle(target)
        const rect = target.getBoundingClientRect()
        if (rect.height <= 0) continue
        const padBlock =
          (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
        const fontSize = parseFloat(cs.fontSize) || 14
        const parsedLh = parseFloat(cs.lineHeight)
        const lineHeight =
          Number.isFinite(parsedLh) && parsedLh > 0 ? parsedLh : fontSize * 1.4
        const contentH = Math.max(0, rect.height - padBlock)
        const lines = Math.max(1, Math.floor(contentH / lineHeight + 0.65))
        measurements.push({ el, target, lines, height: rect.height })
      }
      return measurements
    }

    const applyMeasurements = (
      measurements: {
        el: HTMLElement
        target: HTMLElement
        lines: number
        height: number
      }[]
    ) => {
      for (const { el, target, lines, height } of measurements) {
        if (lines <= 1) {
          el.setAttribute("data-select-clamp", "1")
          el.style.removeProperty("--select-clamp-lines")
          target.style.removeProperty("min-height")
        } else {
          el.removeAttribute("data-select-clamp")
          target.style.minHeight = `${height}px`
          if (el.dataset.cellWrap === "wrap") {
            el.setAttribute("data-select-clamp", "n")
            el.style.setProperty("--select-clamp-lines", String(lines))
          }
        }
      }
    }

    if (!selectClampActive) {
      for (const el of wraps) {
        el.removeAttribute("data-select-clamp")
        el.style.removeProperty("--select-clamp-lines")
        clampTarget(el).style.removeProperty("min-height")
      }
      if (wraps.length === 0) {
        preSelectRef.current = null
        return
      }
      const snapshot = () => {
        if (surface.closest('[data-sidebar-transitioning="true"]')) {
          preSelectRef.current = null
          return
        }
        const rowsMap = new Map<
          HTMLElement,
          { lines: number; height: number }
        >()
        for (const m of measureCurrent()) {
          rowsMap.set(m.el, { lines: m.lines, height: m.height })
        }
        preSelectRef.current = { width: surface.clientWidth, rows: rowsMap }
      }
      // The observer's first call comes after this commit's own layout and
      // before its paint; measuring here would force a layout of the table.
      const ro =
        typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(snapshot)
          : null
      // The cells too: a column that gets its measured width moves their lines
      // without a change of the table's own.
      if (ro) for (const el of [surface, ...wraps]) ro.observe(el)
      else snapshot()
      window.addEventListener("ashy:sidebar-settled", snapshot)
      // An event, not `fonts.ready`: before the first layout has asked for a
      // font, that says ready.
      document.fonts?.addEventListener?.("loadingdone", snapshot)
      return () => {
        document.fonts?.removeEventListener?.("loadingdone", snapshot)
        ro?.disconnect()
        window.removeEventListener("ashy:sidebar-settled", snapshot)
      }
    }
    if (!inSelectMode || wraps.length === 0) return

    let lastWidth = -1

    // Measure each wrapped cell at its normal-mode width (no --select-col) so
    // single-line rows tighten to 1 line without growing while already-wrapped
    // rows keep their exact line count and height without collapsing or shifting text.
    const applyClamp = (preferSnapshot = false) => {
      const snap = preSelectRef.current
      // No width is read here: it would force a layout, and the snapshot is
      // renewed (or dropped) whenever the width changes.
      if (preferSnapshot && snap && wraps.every((el) => snap.rows.has(el))) {
        lastWidth = snap.width
        applyMeasurements(
          wraps.map((el) => {
            const saved = snap.rows.get(el)!
            return { el, target: clampTarget(el), ...saved }
          })
        )
        return
      }
      lastWidth = surface.clientWidth
      const prevSelectCol = table.style.getPropertyValue("--select-col")
      const prevSelectColPriority =
        table.style.getPropertyPriority("--select-col")
      for (const el of wraps) {
        el.removeAttribute("data-select-clamp")
        el.style.removeProperty("--select-clamp-lines")
        clampTarget(el).style.removeProperty("min-height")
      }
      table.style.setProperty("--select-col", "0px", "important")

      const measurements = measureCurrent()

      if (prevSelectCol) {
        table.style.setProperty(
          "--select-col",
          prevSelectCol,
          prevSelectColPriority
        )
      } else {
        table.style.removeProperty("--select-col")
      }

      applyMeasurements(measurements)
    }

    applyClamp(true)

    // useTableColumnBudget dedupes resizes that do not change hidden columns,
    // so observe container width directly while Select Mode is active and
    // re-measure after sidebar collapse/expand or viewport resizes.
    const onWidthChange = () => {
      if (surface.closest('[data-sidebar-transitioning="true"]')) return
      if (surface.clientWidth === lastWidth) return
      preSelectRef.current = null
      applyClamp(false)
    }
    const onSurfaceResize = () => {
      if (surface.closest('[data-sidebar-transitioning="true"]')) return
      // A classic OS scrollbar appearing when BulkBar adds bottom clearance
      // narrows the scroll area by ~10–16px; preserve the pre-Select row lock
      // instead of re-measuring and letting a border-case row wrap.
      if (Math.abs(surface.clientWidth - lastWidth) <= 20) return
      preSelectRef.current = null
      applyClamp(false)
    }
    const onSidebarSettled = () => {
      if (surface.clientWidth === lastWidth) return
      preSelectRef.current = null
      applyClamp(false)
    }
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(onSurfaceResize)
        : null
    resizeObserver?.observe(surface)
    window.addEventListener("resize", onWidthChange, { passive: true })
    window.addEventListener("ashy:sidebar-settled", onSidebarSettled)
    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener("resize", onWidthChange)
      window.removeEventListener("ashy:sidebar-settled", onSidebarSettled)
    }
  }, [
    inSelectMode,
    selectClampActive,
    rows,
    renderedColumns,
    budget.containerWidth,
    budget.rootFontPx,
  ])
  const span = Math.max(1, renderedColumns.length + (showSelectColumn ? 1 : 0))
  // The row link lives in the first column that is never hidden, so it is
  // there at every width (a `hidden md:table-cell` column would hide it).
  const linkColumn = Math.max(
    0,
    renderedColumns.findIndex(
      (c) =>
        !hiddenByWidth(
          tableColumnClass({ ...c, omitPriority: budget.measured })
        )
    )
  )
  const canToggleSelect = Boolean(selection && selectionMode === "toggle")

  const openColumnsAtElement = useCallback(
    (el: HTMLElement, fromFooter = false) => {
      const rect = el.getBoundingClientRect()
      // The element itself, with a gap: the menu goes under it, or over it
      // where there is no room, and never covers it.
      setHeaderMenu({
        x: rect.left,
        y: rect.top - 4,
        height: rect.height + 8,
        fromFooter,
      })
    },
    []
  )
  const openColumnsFromFooter = useCallback(
    (el: HTMLElement) => openColumnsAtElement(el, true),
    [openColumnsAtElement]
  )

  const startSelecting = (rowId: string, focusRow?: HTMLElement) => {
    if (!selection) return
    pendingSelectFocusRowRef.current = focusRow ?? null
    setSelectMode(true)
    selection.toggle(rowId, true, { order: pageIds })
  }

  // Right-click and Shift+F10 / ContextMenu: the row's own menu when it has
  // one (outside Select Mode), else enter Select Mode or toggle the row.
  const selectFromRow = (
    event: React.SyntheticEvent<HTMLElement>,
    rowId: string,
    range: boolean,
    focusRowCheckbox = false
  ) => {
    if (!selection) return
    event.preventDefault()
    setHeaderMenu(null)
    if (selectionMode === "toggle" && !selectModeActive) {
      startSelecting(rowId, focusRowCheckbox ? event.currentTarget : undefined)
    } else {
      cancelSelectAll()
      selection.toggle(rowId, !selection.isSelected(rowId), {
        range,
        order: pageIds,
      })
    }
  }

  const rowHandlers = (row: R, rowId: string) => {
    const own = rowEvents?.(original(row))
    return {
      ...own,
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        if ((event.target as HTMLElement | null)?.closest("input,textarea"))
          return
        if (own?.onContextMenu && !inSelectMode) {
          own.onContextMenu(event)
          return
        }
        selectFromRow(event, rowId, event.shiftKey)
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        if (own?.onKeyDown && !inSelectMode) {
          own.onKeyDown(event)
          if (event.defaultPrevented) return
        }
        if (
          selection &&
          ((event.key === "F10" && event.shiftKey) ||
            event.key === "ContextMenu")
        ) {
          if ((event.target as HTMLElement | null)?.closest("input,textarea"))
            return
          selectFromRow(event, rowId, false, true)
          return
        }
        if (inSelectMode && own?.onKeyDown) own.onKeyDown(event)
      },
    }
  }

  const checkboxLabel = (row: R, index: number) => {
    if (selectLabel) return selectLabel(original(row))
    const name = rowName(columns, row, index)
    return name ? `Select ${name}` : "Select row"
  }

  // The stretched target over a row: toggle in Select Mode, else its link
  // or opener.
  const rowTarget = (
    row: R,
    rowId: string,
    index: number,
    isActive: boolean
  ) =>
    inSelectMode && selection ? (
      <RowAction
        key="select"
        label={checkboxLabel(row, index)}
        pressed={selection.isSelected(rowId)}
        tabIndex={-1}
        ariaHidden
        preventShiftTextSelect
        onClick={(event) => {
          cancelSelectAll()
          selection.toggle(rowId, !selection.isSelected(rowId), {
            range: event.shiftKey,
            order: pageIds,
          })
          event.currentTarget
            .closest("tr, li")
            ?.querySelector<HTMLElement>("[data-row-select]")
            ?.focus({ preventScroll: true })
        }}
      />
    ) : hrefs[index] ? (
      <RowLink
        href={hrefs[index]}
        label={rowLabel?.(original(row)) ?? "Open row"}
      />
    ) : onRowOpen ? (
      <RowAction
        key="open"
        onClick={() => onRowOpen(original(row))}
        label={rowLabel?.(original(row)) ?? "Open row"}
        current={isActive}
      />
    ) : null

  // The count and the pager belong to rows (or steady empty filtered results).
  const showView = rows.length > 0 || showSkeleton || inSelectMode || steady
  const canToggleNow = canToggleSelect && (rows.length > 0 || inSelectMode)
  const toggleSelect = () => {
    pendingSelectFocusRowRef.current = null
    if (selectModeActive) exitSelectMode()
    else setSelectMode(true)
  }
  // A phone's Sort row: the Sort select, and Select at its end (not after
  // a page of rows in the footer; a long-press on a row is a link preview).
  // It always offers the order the list opens with, by its own name where it
  // has one ("Updated (newest)") and else as "Default", unless sorting is
  // hidden (`sortOptions={[]}`).
  const fallbackSortOptions = useMemo(
    () =>
      onSortChange
        ? defaultSortOptions(columns, {
            includeDefault: true,
            rows: rows.length ? rows : measureRows,
          })
        : [],
    [onSortChange, columns, rows, measureRows]
  )
  const resolvedSortOptions = useMemo(() => {
    const base = (sortOptions ?? fallbackSortOptions).filter(
      (option) => option.value !== "none" || defaultSort === "none"
    )
    if (
      base.length === 0 ||
      base.some((option) => option.value === defaultSort)
    ) {
      return base
    }
    const named = fallbackSortOptions.find(
      (option) => option.value === defaultSort
    )
    return [named ?? { ...DEFAULT_SORT, value: defaultSort }, ...base]
  }, [sortOptions, fallbackSortOptions, defaultSort])
  const hasRowOrder = useKept(
    hasOrder({ total, loading: showSkeleton, filters, steady, searched }),
    refreshing
  )
  const hasMobileSort = Boolean(
    resolvedSortOptions.length > 0 && onSortChange && hasRowOrder
  )
  const mobileView =
    showMobileList && (hasMobileSort || canToggleNow) ? (
      <>
        {hasMobileSort && onSortChange ? (
          <SortSelect
            options={resolvedSortOptions}
            fallbackOptions={fallbackSortOptions}
            value={sort}
            defaultValue={defaultSort}
            onChange={onSortChange}
          />
        ) : null}
        {canToggleNow ? (
          <Button
            type="button"
            variant={inSelectMode ? "set" : "outline"}
            data-slot="table-mobile-select"
            aria-pressed={inSelectMode}
            aria-label={inSelectMode ? "Exit select mode" : undefined}
            onClick={toggleSelect}
            // Under 352px its icon alone, so the longest Sort label stays whole.
            className="ml-auto min-w-[5.25rem] max-[22rem]:min-w-8 pointer-coarse:max-[22rem]:min-w-10"
          >
            <ListChecksIcon className="text-muted-foreground" aria-hidden />
            <span className="max-[22rem]:sr-only">
              {inSelectMode ? "Done" : (selectToggleLabel ?? "Select")}
            </span>
          </Button>
        ) : null}
      </>
    ) : null

  return (
    <div
      ref={root}
      id={id}
      data-slot={slot}
      data-density={density === "compact" ? "compact" : undefined}
      data-select-mode={inSelectMode ? "true" : undefined}
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      <SelectGlide root={root} on={inSelectMode} />
      <TableStrip filters={filters} view={mobileView} />
      <div className="flex min-w-0 grow flex-col gap-2">
        <div
          className={cn(
            "min-w-0 overflow-clip surface",
            TABLE_RING,
            // The message stands in the middle of the card, also of one that
            // grew to the foot of its neighbour (MainAside).
            showHeader
              ? TABLE_CARD
              : "flex shrink-0 grow flex-col justify-center",
            density === "compact" && "table-dense"
          )}
        >
          {showDesktopTable ? (
            <div
              ref={surfaceRef}
              data-table-budget={budgetCss ? budgetScopeId : undefined}
              className={cn(
                "@container/table min-w-0",
                viewport === null && "max-sm:hidden"
              )}
            >
              {budgetCss ? <style>{budgetCss}</style> : null}
              <Table
                aria-label={label}
                aria-busy={loading || polling || undefined}
                data-polling={(polling && !loading) || undefined}
                tabIndex={-1}
                data-table-home=""
                // Until the checkboxes have slid out: text tightened to one line
                // for them must not wrap again before they are gone.
                data-select-mode={
                  inSelectMode || select.leaving ? "true" : undefined
                }
                data-select-leaving={select.leaving || undefined}
                data-overflow-fallback={
                  useFixedLayout && budget.overflowFallback ? "true" : undefined
                }
                style={
                  useFixedLayout &&
                  budget.overflowFallback &&
                  budget.minTableWidth
                    ? {
                        minWidth: `calc(${budget.minTableWidth}px + var(--select-col))`,
                      }
                    : undefined
                }
                className={cn(
                  // Its ring is the card's (TABLE_RING): round, and as high as it.
                  "outline-none",
                  useFixedLayout && "table-fixed"
                )}
              >
                <colgroup
                  // On the columns, which read it, not on the table: it slides
                  // with --select-col, and every cell would inherit it.
                  style={
                    useFixedLayout &&
                    budget.overflowFallback &&
                    budget.minTableWidth
                      ? ({
                          "--table-w": `calc(${budget.minTableWidth}px + var(--select-col))`,
                        } as React.CSSProperties)
                      : undefined
                  }
                >
                  {showSelectColumn && selection ? (
                    <col data-cell="select" className="w-(--select-col)" />
                  ) : null}
                  {renderedColumns.map((column) => (
                    <col
                      key={column.id}
                      data-col-id={column.id}
                      className={
                        budget.measured
                          ? undefined
                          : tableColClass({
                              priority: column.priority,
                              className: column.className,
                            })
                      }
                      style={
                        !useFixedLayout
                          ? columnHeadStyle(column, budget.rootFontPx)
                          : undefined
                      }
                    />
                  ))}
                </colgroup>
                {showHeader ? (
                  <TableHeader
                    {...cutTextTitles}
                    onContextMenu={
                      columnsKey
                        ? (event) => {
                            event.preventDefault()
                            setHeaderMenu({
                              x: event.clientX,
                              y: event.clientY,
                            })
                          }
                        : undefined
                    }
                    onKeyDown={
                      columnsKey
                        ? (event) => {
                            if (
                              event.key !== "ContextMenu" &&
                              !(event.key === "F10" && event.shiftKey)
                            ) {
                              return
                            }
                            event.preventDefault()
                            const target =
                              event.target instanceof HTMLElement
                                ? event.target
                                : event.currentTarget
                            openColumnsAtElement(target)
                          }
                        : undefined
                    }
                  >
                    {heads.map((headRow, depth) => {
                      const visibleHeads = headRow.flatMap((head) => {
                        // A group's head spans the columns of it that fit.
                        const colSpan = head.leaves.filter(fits).length
                        return colSpan > 0 ? [{ head, colSpan }] : []
                      })
                      if (
                        visibleHeads.length === 0 ||
                        visibleHeads.every(({ head }) => head.placeholder)
                      ) {
                        return null
                      }
                      if (noRowsYet) {
                        return (
                          <TableRow key={depth} aria-hidden>
                            <TableHead colSpan={span} />
                          </TableRow>
                        )
                      }
                      return (
                        <TableRow key={depth}>
                          {showSelectColumn && selection ? (
                            <SelectHead />
                          ) : null}
                          {visibleHeads.map(({ head, colSpan }) => (
                            <SortHead
                              key={head.key}
                              colId={head.colId}
                              sorted={head.sorted}
                              isDefault={sort === defaultSort}
                              align={head.layout.align}
                              className={tableHeadClass({
                                ...head.layout,
                                omitPriority: budget.measured,
                              })}
                              colSpan={colSpan > 1 ? colSpan : undefined}
                              onSort={head.onSort}
                            >
                              {head.content}
                            </SortHead>
                          ))}
                        </TableRow>
                      )
                    })}
                  </TableHeader>
                ) : null}
                <TableBody {...cutTextTitles} className={cn(dim)}>
                  {showSkeleton ? (
                    Array.from({ length: skeletonRows }, (_, index) => (
                      <TableRow key={index} className="animate-skeleton-in">
                        <TableCell colSpan={span}>
                          <Skeleton
                            className={cn("w-full", skeletonClassName)}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  ) : rows.length ? (
                    rows.map((row, index) => {
                      const rowId = pageIds[index]
                      const interactive = Boolean(
                        inSelectMode || hrefs[index] || onRowOpen
                      )
                      const isActive =
                        activeRowId != null && rowId === activeRowId
                      return (
                        <RowSelectContext
                          key={rowId}
                          value={
                            canToggleSelect ? () => startSelecting(rowId) : null
                          }
                        >
                          <TableRow
                            {...rowHandlers(row, rowId)}
                            data-active={isActive ? "true" : undefined}
                            data-state={
                              selection?.isSelected(rowId)
                                ? "selected"
                                : undefined
                            }
                            // Multiline or top alignment: disables single-line text-box-trim (kit.css).
                            data-multiline={multiline || alignTop || undefined}
                            className={cn(
                              interactive && "row-host",
                              (multiline || alignTop) && "[&>td]:leading-6",
                              alignTop && "[&>td]:align-top"
                            )}
                          >
                            {showSelectColumn && selection ? (
                              <SelectCell
                                selection={selection}
                                id={rowId}
                                order={pageIds}
                                label={checkboxLabel(row, index)}
                                leaving={select.leaving}
                              />
                            ) : null}
                            {renderedColumns.map((column, at) => {
                              const value = column.cell(row, { index })
                              const isText =
                                typeof value === "string" ||
                                typeof value === "number"
                              // Plain text needs an element of its own to glide.
                              const content =
                                isText && canToggleSelect ? (
                                  <span>{value}</span>
                                ) : (
                                  value
                                )
                              const isFlexible =
                                !column.width &&
                                parseWidthClassPx(column.className) === null &&
                                column.cellKind !== "menu"
                              const effectiveWrap =
                                column.wrap ??
                                (useFixedLayout && isFlexible
                                  ? "truncate"
                                  : undefined)
                              // Inert directly on the other cells, and one element
                              // tree for the link cell, so toggling Select Mode
                              // never unmounts or remounts cell subtrees.
                              const rendered = effectiveWrap ? (
                                <div
                                  data-cell-wrap={effectiveWrap}
                                  inert={
                                    (inSelectMode && at === linkColumn) ||
                                    undefined
                                  }
                                  className={cn(
                                    "min-w-0",
                                    columnWrapContentClass(effectiveWrap)
                                  )}
                                >
                                  {content}
                                </div>
                              ) : at === linkColumn && canToggleSelect ? (
                                <div
                                  inert={inSelectMode || undefined}
                                  className="contents"
                                >
                                  {content}
                                </div>
                              ) : (
                                content
                              )
                              return (
                                <TableCell
                                  key={column.id}
                                  data-col-id={column.id}
                                  inert={
                                    (inSelectMode && at !== linkColumn) ||
                                    undefined
                                  }
                                  data-cell={
                                    column.cellKind ??
                                    (isText ? "text" : undefined)
                                  }
                                  className={cn(
                                    multiline &&
                                      column.cellKind !== "menu" &&
                                      "py-2.5 in-[.table-dense]:pt-(--row-pad-top) in-[.table-dense]:pb-(--row-pad-bottom)",
                                    column.align === "end" &&
                                      "text-right tabular-nums",
                                    tableColumnClass({
                                      ...column,
                                      omitPriority: budget.measured,
                                    })
                                  )}
                                >
                                  {at === linkColumn
                                    ? rowTarget(row, rowId, index, isActive)
                                    : null}
                                  {rendered}
                                </TableCell>
                              )
                            })}
                          </TableRow>
                        </RowSelectContext>
                      )
                    })
                  ) : (
                    <TableRow>
                      <TableCell
                        colSpan={span}
                        className="h-28 text-center whitespace-normal text-muted-foreground has-data-[slot=empty]:h-auto has-data-[slot=empty]:p-0 has-data-[slot=empty]:first:pl-0 has-data-[slot=empty]:last:pr-0"
                      >
                        {message}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          ) : null}
          {showMobileList ? (
            <div className={cn("min-w-0", viewport === null && "sm:hidden")}>
              {showSkeleton ? (
                <div
                  className="animate-skeleton-in divide-y divide-(--divider)"
                  aria-busy="true"
                >
                  {Array.from({ length: skeletonRows }, (_, i) => (
                    <div
                      key={i}
                      data-slot="skeleton-phone-row"
                      className={cn(
                        "grid gap-1 px-(--surface-pad) in-[.table-dense]:py-2",
                        density === "compact" ? "py-2" : "py-2.5"
                      )}
                    >
                      <PhoneRowSkeleton lines={mobileSkeletonLines} />
                    </div>
                  ))}
                </div>
              ) : rows.length ? (
                <ul
                  {...cutTextTitles}
                  aria-label={label}
                  aria-busy={refreshing || polling || undefined}
                  data-badge-size="compact"
                  data-select-leaving={select.leaving || undefined}
                  tabIndex={-1}
                  data-table-home=""
                  className={cn(
                    "relative divide-y outline-none after:pointer-events-none after:absolute after:inset-0 after:z-1 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                    dim
                  )}
                >
                  {rows.map((row, index) => {
                    const rowId = pageIds[index]
                    const interactive = Boolean(
                      inSelectMode || hrefs[index] || onRowOpen
                    )
                    const isActive =
                      activeRowId != null && rowId === activeRowId
                    return (
                      <RowSelectContext
                        key={rowId}
                        value={
                          canToggleSelect ? () => startSelecting(rowId) : null
                        }
                      >
                        <li
                          {...rowHandlers(row, rowId)}
                          data-active={isActive ? "true" : undefined}
                          data-state={
                            selection?.isSelected(rowId)
                              ? "selected"
                              : undefined
                          }
                          className={cn(
                            // minmax(0,1fr): a long name truncates instead of widening
                            // the track past the card (counts stay on screen).
                            "@container/row grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 px-(--surface-pad) text-sm transition-colors duration-150 ease-out in-[.table-dense]:py-2 has-[[aria-expanded=true]]:bg-table-hover",
                            density === "compact" ? "py-2" : "py-2.5",
                            showSelectColumn &&
                              (select.leaving
                                ? "grid-cols-[0_minmax(0,1fr)] gap-x-0"
                                : "grid-cols-[auto_minmax(0,1fr)] gap-x-0"),
                            interactive && "row-host"
                          )}
                        >
                          {showSelectColumn && selection ? (
                            // The checkbox's own column, above the row link, in
                            // every line of the row.
                            <span
                              data-select-box=""
                              inert={select.leaving || undefined}
                              className="row-span-full flex items-start pt-0.5"
                            >
                              <SelectRowCheckbox
                                selection={selection}
                                id={rowId}
                                order={pageIds}
                                label={checkboxLabel(row, index)}
                              />
                            </span>
                          ) : null}
                          {rowTarget(row, rowId, index, isActive)}
                          {/* One wrapper in both modes, so the row's own menu isn't
                          remounted as it closes. */}
                          <div
                            data-select-beside=""
                            inert={inSelectMode || undefined}
                            className={
                              showSelectColumn
                                ? "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1"
                                : "contents"
                            }
                          >
                            {mobileRow ? (
                              mobileRow(original(row))
                            ) : (
                              <ColumnsPhoneRow
                                columns={shown}
                                row={row}
                                index={index}
                              />
                            )}
                          </div>
                        </li>
                      </RowSelectContext>
                    )
                  })}
                </ul>
              ) : (
                <div
                  tabIndex={-1}
                  data-table-home=""
                  aria-busy={refreshing || polling || undefined}
                  className={cn(
                    "flex min-h-28 items-center justify-center p-4 text-center text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset has-data-[slot=empty]:p-0",
                    dim
                  )}
                >
                  {message}
                </div>
              )}
            </div>
          ) : null}
        </div>
        {showSkeleton ? (
          showView && (pager || rowsPerPage || summary) ? (
            <div
              data-slot="table-foot"
              aria-hidden="true"
              className="min-h-8 pointer-coarse:min-h-10"
            />
          ) : null
        ) : (
          <TableFooter
            pager={showView ? pager : null}
            rowsPerPage={showView ? rowsPerPage : null}
            summary={showView ? summary : null}
            visibility={columnsKey ? visibility : undefined}
            onOpenColumns={columnsKey ? openColumnsFromFooter : undefined}
            columnsOpen={Boolean(headerMenu?.fromFooter)}
            onToggleSelect={
              canToggleNow && viewport !== false ? toggleSelect : undefined
            }
            selectMode={inSelectMode}
            selectLabel={selectToggleLabel}
            hideColumnsOnMobile
          />
        )}
      </div>
      {selection && bulkActions ? (
        <BulkBar
          variant="footer"
          active={inSelectMode}
          count={selection.count}
          noun={selectionNoun}
          onClear={() => {
            cancelSelectAll()
            selection.clear()
          }}
          page={{
            count: pageIds.length,
            only: selection.isOnlyPage(pageIds),
            onSelect: () => {
              cancelSelectAll()
              selection.selectPage(pageIds)
            },
          }}
          all={
            selectAll
              ? {
                  count: selectAll.count,
                  busy: selectingAll,
                  onSelect: () => {
                    cancelSelectAll()
                    const seq = selectAllReqRef.current.seq
                    const controller = new AbortController()
                    selectAllReqRef.current.controller = controller
                    // Ids at hand are selected at once; a server's come in a
                    // promise, whose rejection is the screen's to report.
                    try {
                      const ids = selectAll.ids(controller.signal)
                      if ("then" in ids) {
                        setSelectingAll(true)
                        const settled = () => {
                          if (selectAllReqRef.current.seq !== seq) return false
                          selectAllReqRef.current.controller = null
                          setSelectingAll(false)
                          return true
                        }
                        // A failure ends the wait at once, with its toast.
                        void ids.then(undefined, settled)
                        void withMinDuration(() => ids).then(
                          (resolved) => {
                            if (settled()) selection.set(resolved)
                          },
                          () => {}
                        )
                      } else {
                        selectAllReqRef.current.controller = null
                        selection.set(ids)
                      }
                    } catch {
                      selectAllReqRef.current.controller = null
                      // Nothing changes.
                    }
                  },
                }
              : undefined
          }
          offPage={offPageIds.length}
          busy={bulkBusy}
          notice={
            selection.clearedByReset ? "Selection cleared: filter changed" : ""
          }
          trailing={
            inSelectMode ? (
              <Button
                type="button"
                variant="outline"
                onClick={exitSelectMode}
                data-slot="select-mode-done"
              >
                Done
              </Button>
            ) : undefined
          }
        >
          {bulkActions(selection.ids, { offPage: offPageIds })}
        </BulkBar>
      ) : null}
      {columnsKey ? (
        <ColumnsContextMenu
          open={headerMenu}
          onClose={() => setHeaderMenu(null)}
          visibility={visibility}
          noRoom={hiddenIds}
        />
      ) : null}
    </div>
  )
}

/** The nearest ancestor of `el` configured to scroll vertically (else the page). */
function closestScroller(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === "auto" || overflowY === "scroll") return node
  }
  return document.scrollingElement instanceof HTMLElement
    ? document.scrollingElement
    : null
}
