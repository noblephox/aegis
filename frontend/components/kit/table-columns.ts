import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/**
 * Container-aware column visibility priority for responsive non-scrollable
 * tables (`@container/table`, so tables inside `MainAside`, `Tabs`, or `Card`
 * adapt to their own container width rather than the viewport):
 * - `1`: always shown (primary name/title, status, row actions)
 * - `2`: shown from `600px` table container width
 * - `3`: shown from `840px` table container width
 * - `4`: shown from `1080px` table container width
 */
export type ColumnPriority = 1 | 2 | 3 | 4

/**
 * Cell text wrapping behavior in normal mode.
 * When Select Mode is active (`data-select-mode="true"`), `"clamp-2"` and
 * `"wrap"` automatically tighten to single-line truncation so revealing the
 * checkbox column shrinks text cleanly without increasing row height.
 */
export type ColumnWrap = "clamp-2" | "truncate" | "wrap"

/**
 * How a column is laid out: the same fields on a `ListColumn` and in a
 * `DataTable` column's `meta`, read by one table core (table-core.tsx).
 */
export type ColumnLayout = {
  align?: "start" | "end"
  /** Responsive visibility priority by table width (see `ColumnPriority`). */
  priority?: ColumnPriority
  /** Cell wrapping in normal mode; tightens to single-line truncate in Select Mode. */
  wrap?: ColumnWrap
  /**
   * `"fit"`: as wide as its head and the widest cell (text, Tag,
   * StatusBadge, EntityChip, NameLine, Time; components/kit/cell-width.ts).
   * Or a width class ("w-28"), never narrower than that. None: the column is
   * flexible and takes the room left.
   */
  width?: string
  /** Minimum readable width floor in px enforced by the responsive column budget. */
  minWidth?: number
  /**
   * A flexible (widthless) column's share of the room no column needs;
   * default 1. Room that is needed goes by need: each flexible column up to
   * its widest cell.
   */
  grow?: number
  /** On th and td: widths and responsive hiding, e.g. "hidden lg:table-cell". */
  className?: string
  /** The Columns menu's name for it, when `header` isn't a plain string. */
  label?: string
  /** false: always shown, the menu can't hide it (the name column). */
  hideable?: boolean
  /** Explicit cell kind for CSS alignment without :has() selectors (e.g. "menu"). */
  cellKind?: "menu" | "text"
  /** Marks a numeric column (e.g. left-aligned partition #) for phone Sort labels. */
  numeric?: boolean
}

/** A `ListTable` column: its layout, head, cell and server sort field. */
export type ListColumn<T> = ColumnLayout & {
  id: string
  header: ReactNode
  cell: (row: T, ctx: { index: number }) => ReactNode
  /** Server sort field; makes the header a sort button. */
  sort?: string
  /** First click sorts this way (default "asc"; times and severities want "desc"). */
  sortFirst?: "asc" | "desc"
}

export const PRIORITY_MIN_WIDTH: Record<ColumnPriority, number> = {
  1: 0,
  2: 600,
  3: 840,
  4: 1080,
}

/** Default minimum readable width for the primary flexible column (px). */
export const DEFAULT_PRIMARY_MIN_WIDTH = 140
/** Default minimum readable width for secondary flexible columns (px). */
export const DEFAULT_FLEX_MIN_WIDTH = 80
/** Default width reserved for a row-menu actions column (`w-11` = 2.75rem). */
export const DEFAULT_MENU_REM = 2.75
export const DEFAULT_MENU_WIDTH = 44
/** Width of the Select Mode checkbox column (`w-10` = 2.5rem). */
export const SELECT_COLUMN_REM = 2.5
export const SELECT_COLUMN_WIDTH = 40

/** Standard Tailwind v4 viewport breakpoints in CSS px (media-query rem = 16px). */
const VIEWPORT_BREAKPOINT_PX: Record<string, number> = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
}

const PRIORITY_CLASS: Record<ColumnPriority, string> = {
  1: "",
  2: "hidden @[600px]/table:table-cell",
  3: "hidden @[840px]/table:table-cell",
  4: "hidden @[1080px]/table:table-cell",
}

const COL_PRIORITY_CLASS: Record<ColumnPriority, string> = {
  1: "",
  2: "hidden @[600px]/table:table-column",
  3: "hidden @[840px]/table:table-column",
  4: "hidden @[1080px]/table:table-column",
}

const LEGACY_COL_VISIBILITY: Record<string, string> = {
  "sm:table-cell": "sm:table-column",
  "md:table-cell": "md:table-column",
  "lg:table-cell": "lg:table-column",
  "xl:table-cell": "xl:table-column",
  "2xl:table-cell": "2xl:table-column",
}

export function columnPriorityClass(priority?: ColumnPriority): string {
  return priority ? PRIORITY_CLASS[priority] : ""
}

export function columnWrapClass(wrap?: ColumnWrap): string {
  if (wrap === "clamp-2") return "whitespace-normal [overflow-wrap:anywhere]"
  if (wrap === "wrap") return "whitespace-normal [overflow-wrap:anywhere]"
  if (wrap === "truncate") return "truncate"
  return ""
}

export function columnWrapContentClass(wrap?: ColumnWrap): string {
  if (wrap === "clamp-2") return "whitespace-normal [overflow-wrap:anywhere]"
  if (wrap === "wrap") return "whitespace-normal [overflow-wrap:anywhere]"
  if (wrap === "truncate") return "block truncate"
  return ""
}

/**
 * Parses a fixed Tailwind width utility (e.g. `w-24` -> `6rem` = 96px at 16px
 * root or 120px at 20px root, `w-[140px]` -> 140, `w-[10rem]` -> 10 * rootFontPx)
 * from `width` / `className`. Returns `null` for flexible columns.
 */
export function parseWidthClassPx(
  ...args: (string | number | undefined)[]
): number | null {
  let rootFontPx = 16
  const classes: string[] = []
  for (const arg of args) {
    if (typeof arg === "number") {
      if (Number.isFinite(arg) && arg > 0) rootFontPx = arg
    } else if (typeof arg === "string" && arg) {
      classes.push(arg)
    }
  }
  const combined = classes.join(" ")
  if (!combined) return null

  const spacingUnit = rootFontPx / 4 // Tailwind v4 `--spacing` = 0.25rem
  let found: number | null = null
  for (const token of combined.split(/\s+/)) {
    if (token.includes(":")) continue
    const scale = /^w-(\d+(?:\.\d+)?)$/.exec(token)
    if (scale) {
      found = Number(scale[1]) * spacingUnit
      continue
    }
    const arbPx = /^w-\[(\d+(?:\.\d+)?)px\]$/.exec(token)
    if (arbPx) {
      found = Number(arbPx[1])
      continue
    }
    const arbRem = /^w-\[(\d+(?:\.\d+)?)rem\]$/.exec(token)
    if (arbRem) {
      found = Number(arbRem[1]) * rootFontPx
    }
  }
  return found
}

function parseMinWidthClassPx(
  rootFontPx: number,
  ...classes: (string | undefined)[]
): number | null {
  const combined = classes.filter(Boolean).join(" ")
  if (!combined) return null

  const spacingUnit = rootFontPx / 4
  let found: number | null = null
  for (const token of combined.split(/\s+/)) {
    if (token.includes(":")) continue
    const scale = /^min-w-(\d+(?:\.\d+)?)$/.exec(token)
    if (scale) {
      found = Number(scale[1]) * spacingUnit
      continue
    }
    const arbPx = /^min-w-\[(\d+(?:\.\d+)?)px\]$/.exec(token)
    if (arbPx) {
      found = Number(arbPx[1])
      continue
    }
    const arbRem = /^min-w-\[(\d+(?:\.\d+)?)rem\]$/.exec(token)
    if (arbRem) {
      found = Number(arbRem[1]) * rootFontPx
    }
  }
  return found
}

/**
 * Inspects caller-supplied responsive hiding classes such as
 * `"hidden md:table-cell"`, `"hidden lg:table-cell"`, or
 * `"hidden @[600px]/table:table-cell"` so the budget solver and `colSpan`
 * stay in sync with CSS visibility.
 */
export function parseLegacyResponsiveVisibility(className?: string): {
  viewportMinPx: number | null
  containerMinPx: number | null
  alwaysHidden: boolean
} {
  if (!className) {
    return { viewportMinPx: null, containerMinPx: null, alwaysHidden: false }
  }
  const tokens = className.trim().split(/\s+/)
  if (!tokens.includes("hidden")) {
    return { viewportMinPx: null, containerMinPx: null, alwaysHidden: false }
  }

  let viewportMinPx: number | null = null
  let containerMinPx: number | null = null

  for (const token of tokens) {
    const vpMatch = /^(sm|md|lg|xl|2xl):(table-cell|block|inline-block|flex)$/.exec(
      token
    )
    if (vpMatch) {
      const px = VIEWPORT_BREAKPOINT_PX[vpMatch[1]]
      viewportMinPx =
        viewportMinPx === null ? px : Math.min(viewportMinPx, px)
      continue
    }
    const arbVp = /^min-\[(\d+(?:\.\d+)?)px\]:(table-cell|block|flex)$/.exec(
      token
    )
    if (arbVp) {
      const px = Number(arbVp[1])
      viewportMinPx =
        viewportMinPx === null ? px : Math.min(viewportMinPx, px)
      continue
    }
    const cqMatch = /^@\[(\d+(?:\.\d+)?)px\](?:\/[a-z0-9_-]+)?:(table-cell|block|flex)$/.exec(
      token
    )
    if (cqMatch) {
      const px = Number(cqMatch[1])
      containerMinPx =
        containerMinPx === null ? px : Math.min(containerMinPx, px)
    }
  }

  return {
    viewportMinPx,
    containerMinPx,
    alwaysHidden: viewportMinPx === null && containerMinPx === null,
  }
}

/** Strips legacy responsive `hidden` / `*:table-cell` tokens once JS budget owns visibility. */
export function stripLegacyVisibilityClasses(className?: string): string {
  if (!className) return ""
  return className
    .trim()
    .split(/\s+/)
    .filter(
      (token) =>
        token !== "hidden" &&
        !/^(sm|md|lg|xl|2xl):table-cell$/.test(token) &&
        !/^min-\[\d+(?:\.\d+)?px\]:table-cell$/.test(token) &&
        !/^@\[\d+(?:\.\d+)?px\](?:\/[a-z0-9_-]+)?:table-cell$/.test(token)
    )
    .join(" ")
}

/** A column as wide as what it holds (`width: "fit"`). */
export const FIT_WIDTH = "fit"
/** A head longer than this is cut: one long head must not squeeze a table. */
export const MAX_HEAD_PX = 176
/** Past this a column's longest text is a paragraph, not a name to show whole. */
const MAX_CELL_PX = 640
/**
 * What a cut name (`fit` + truncate) grows to at most. One long owner or
 * target is an outlier: it is cut at this, so the flexible name column keeps
 * its room instead of every row's name wrapping.
 */
export const MAX_FIT_PX = 240
/** A cell's side padding (`px-3`), and what the table's first and last columns add (`pl-4`, `pr-4`). */
const CELL_PAD_PX = 24
const EDGE_PAD_PX = 4
/** What a sort button needs beyond its text: the arrow mostly sits in the cell's own padding (sort-head.tsx), plus room for Linux/macOS font variance. */
const SORT_PX = 10

export type ColumnBudgetItem = {
  id: string
  priority?: ColumnPriority
  /** A width class (`w-28`), or `"fit"`: as wide as its head and its widest cell. */
  width?: string
  minWidth?: number
  className?: string
  hideable?: boolean
  cellKind?: "menu" | "text"
  wrap?: ColumnWrap
  /** A flexible column's share of the room nothing needs (default 1). */
  grow?: number
  /** The head's width on one line (`columnHeadPx`), at a 16px root. */
  headPx?: number
  /** The widest cell's width on one line (`columnCellPx`), at a 16px root; undefined when it can't be known. */
  cellPx?: number
}

/** A column's `grow`, or 1 when unset or not a positive number. */
export function columnGrow(col: { grow?: number }): number {
  return col.grow !== undefined && Number.isFinite(col.grow) && col.grow > 0
    ? col.grow
    : 1
}

/** Independent outer-edge padding flags (left `+4px` when first cell, right `+4px` when last cell). */
export type EdgePad = boolean | { left?: boolean; right?: boolean }

function edgePadPx(edge?: EdgePad): number {
  if (!edge) return 0
  if (typeof edge === "boolean") return EDGE_PAD_PX
  return (edge.left ? EDGE_PAD_PX : 0) + (edge.right ? EDGE_PAD_PX : 0)
}

/** A head's width from its label's: padding, the sort arrow, a hair to spare. */
export function columnHeadPx(
  labelPx: number,
  options: {
    sortable?: boolean
    edge?: EdgePad
    leftEdge?: boolean
    rightEdge?: boolean
  } = {}
): number {
  const pad =
    options.leftEdge !== undefined || options.rightEdge !== undefined
      ? (options.leftEdge ? EDGE_PAD_PX : 0) +
        (options.rightEdge ? EDGE_PAD_PX : 0)
      : edgePadPx(options.edge)
  return Math.min(
    MAX_HEAD_PX,
    Math.ceil(labelPx) +
      2 +
      CELL_PAD_PX +
      (options.sortable ? SORT_PX : 0) +
      pad
  )
}

/**
 * A cell's width from its content's: padding and a little room, in steps of
 * 4px, so a letter more or less in a polled row moves nothing.
 */
export function columnCellPx(
  contentPx: number,
  edge: EdgePad = false
): number {
  return Math.ceil((contentPx + 2 + CELL_PAD_PX + edgePadPx(edge)) / 4) * 4
}

type SizedColumn = {
  id: string
  order: number
  priority: ColumnPriority
  hideable: boolean
  isMenu: boolean
  legacy: ReturnType<typeof parseLegacyResponsiveVisibility>
  isLegacyResponsive: boolean
  /**
   * - `fixed`: one width, whatever the table's (`floorPx`);
   * - `fit`: a name that may be cut: from `floorPx` to `needPx`, no further;
   * - `flex`: takes the room left, from `floorPx` up.
   */
  kind: "fixed" | "fit" | "flex"
  /** What it never goes under: its head at least, all of it if it can't be cut. */
  floorPx: number
  /** The width at which nothing in it is cut. */
  needPx: number
  /** `needPx` comes from the cells, not just the floor. */
  needKnown: boolean
  grow: number
}

/**
 * What each column needs. The rule (docs/DESIGN_GUIDELINES.md §7 Tables): no
 * column is narrower than its head, nor, when its cells can't be cut, than
 * its widest cell. Which columns show depends only on the floors.
 */
function sizeColumns(
  columns: readonly ColumnBudgetItem[],
  rootFontPx: number
): SizedColumn[] {
  const scale = rootFontPx / 16
  let primaryAssigned = false
  return columns.map((col, order) => {
    const classPx = parseWidthClassPx(col.width, col.className, rootFontPx)
    const minClassPx = parseMinWidthClassPx(rootFontPx, col.width, col.className)
    const legacy = parseLegacyResponsiveVisibility(col.className)
    const isMenu = col.cellKind === "menu"
    const isFit = col.width === FIT_WIDTH
    const headPx = (col.headPx ?? 0) * scale
    const cellPx =
      col.cellPx === undefined
        ? undefined
        : Math.min(col.cellPx * scale, MAX_CELL_PX)
    const declaredPx = Math.max(
      classPx ?? (isMenu ? DEFAULT_MENU_REM * rootFontPx : 0),
      col.minWidth ?? 0
    )

    let kind: SizedColumn["kind"]
    let floorPx: number
    let needPx: number
    if (isMenu) {
      kind = "fixed"
      floorPx = needPx = declaredPx
    } else if (classPx !== null || isFit) {
      floorPx = Math.max(declaredPx, headPx)
      if (cellPx === undefined) {
        kind = "fixed"
        needPx = floorPx
      } else if (col.wrap === "truncate" || (isFit && col.wrap)) {
        kind = "fit"
        if (isFit && col.minWidth === undefined)
          floorPx = Math.max(floorPx, Math.min(cellPx, DEFAULT_FLEX_MIN_WIDTH))
        needPx = Math.max(floorPx, Math.min(cellPx, MAX_FIT_PX * scale))
      } else {
        kind = "fixed"
        // Wrapping text in a sized column wraps at the size it was given.
        if (!col.wrap) floorPx = Math.max(floorPx, cellPx)
        needPx = floorPx
      }
    } else {
      kind = "flex"
      floorPx = Math.max(
        col.minWidth ??
          Math.max(
            primaryAssigned
              ? DEFAULT_FLEX_MIN_WIDTH
              : DEFAULT_PRIMARY_MIN_WIDTH,
            minClassPx ?? 0
          ),
        headPx
      )
      needPx = Math.max(floorPx, cellPx ?? 0)
      primaryAssigned = true
    }
    return {
      id: col.id,
      order,
      priority: col.priority ?? 1,
      hideable: col.hideable !== false,
      isMenu,
      legacy,
      isLegacyResponsive:
        legacy.viewportMinPx !== null || legacy.containerMinPx !== null,
      kind,
      floorPx,
      needPx,
      needKnown: cellPx !== undefined,
      grow: columnGrow(col),
    }
  })
}

/**
 * Whether the flexible columns share the room left by `grow` alone: two or
 * more of them, and what they hold is not known for any.
 */
function sharesBlindly(active: readonly SizedColumn[]): boolean {
  const flex = active.filter((col) => col.kind === "flex")
  return flex.length > 1 && !flex.some((col) => col.needKnown)
}

export type ColumnBudgetOptions = {
  /** Extra fixed width in px (deprecated alias; prefer `selectColumn`). */
  extraFixedPx?: number
  /** Reserve the `w-10` (2.5rem) Select Mode checkbox column scaled by `rootFontPx`. */
  selectColumn?: boolean
  /** Current document root font size in px (default 16). */
  rootFontPx?: number
  /** Current viewport width in px for legacy `hidden md:table-cell` classes. */
  viewportWidth?: number | null
}

export type TableColumnBudgetResult = {
  /** True once a non-zero container width has been measured on the client. */
  measured: boolean
  containerWidth: number | null
  /** Current root font size in px used for width math. */
  rootFontPx: number
  /** Column IDs hidden by priority thresholds, legacy CSS breakpoints, or width shedding. */
  hiddenIds: ReadonlySet<string>
  /**
   * True when even priority-1 columns exceed `containerWidth` (infeasible
   * budget). The table applies `minTableWidth` so priority-1 columns never
   * crush below their floors and instead use the accessible horizontal scroller.
   */
  overflowFallback: boolean
  /** Minimum table width (px) to enforce when `overflowFallback` is true. */
  minTableWidth: number | null
}

function requiredTableWidth(
  active: readonly SizedColumn[],
  extraFixedPx: number
): number {
  let required = extraFixedPx
  let growSum = 0
  let maxFloorPerShare = 0
  const blind = sharesBlindly(active)
  for (const col of active) {
    if (blind && col.kind === "flex") {
      growSum += col.grow
      maxFloorPerShare = Math.max(maxFloorPerShare, col.floorPx / col.grow)
    } else required += col.floorPx
  }
  // Columns that share by `grow` each stay >= their floor iff one share >=
  // the largest floor-per-share: room >= growSum * max(floor / grow).
  return required + growSum * maxFloorPerShare
}

const px = (value: number) => `${Math.round(value * 100) / 100}px`
const part = (value: number, of: number) => {
  const rounded = Math.round((value / of) * 10000) / 10000
  return rounded === 1 ? "" : ` * ${rounded}`
}

/**
 * The CSS width of every column of a table that shows exactly `active`:
 *
 * 1. fixed columns take their width;
 * 2. every other column takes its floor;
 * 3. what is left goes first to the names that would be cut (`fit`), up to
 *    what they need (at most `MAX_FIT_PX`), then to the flexible columns, each by what it still
 *    needs, and what nobody needs to the flexible columns by `grow`.
 *
 * `100cqw` is the `@container/table` surface and `--select-col` the Select
 * Mode column (app/kit.css), so each width is a plain length that holds on
 * the server's first paint, at every width, and while either one animates.
 * (A percentage would not do: `calc()` with a percentage is `auto` on a
 * table cell.) A lone flexible column is `auto`: the rest of the table.
 */
function widthsOf(
  active: readonly SizedColumn[],
  tableWidth = "100cqw"
): Map<string, string> {
  const widths = new Map<string, string>()
  const flex = active.filter((col) => col.kind === "flex")
  const blind = sharesBlindly(active)
  const fit = active.filter(
    (col) => col.kind === "fit" && !blind && col.needPx > col.floorPx
  )
  const growSum = flex.reduce((total, col) => total + col.grow, 0)
  const floors = active.reduce(
    (total, col) =>
      total + (blind && col.kind === "flex" ? 0 : col.floorPx),
    0
  )
  // Select Mode takes its column's width from the flexible columns.
  const room = `${tableWidth} - ${px(floors)} - var(--select-col)`
  const fitNeed = fit.reduce((sum, col) => sum + col.needPx - col.floorPx, 0)
  const flexNeed = flex.reduce((sum, col) => sum + col.needPx - col.floorPx, 0)

  for (const col of active) {
    if (col.kind === "flex" && flex.length === 1) {
      widths.set(col.id, "auto")
    } else if (col.kind === "flex" && blind) {
      widths.set(col.id, `calc((${room})${part(col.grow, growSum)})`)
    } else if (col.kind === "flex") {
      const more = col.needPx - col.floorPx
      const left = fitNeed ? `${room} - ${px(fitNeed)}` : room
      widths.set(
        col.id,
        `calc(${px(col.floorPx)}` +
          ` + clamp(0px - var(--select-col), ${room}, 0px)${part(col.grow, growSum)}` +
          (more > 0
            ? ` + clamp(0px, ${left}, ${px(flexNeed)})${part(more, flexNeed)}`
            : "") +
          ` + max(0px, ${left} - ${px(flexNeed)})${part(col.grow, growSum)})`
      )
    } else if (fit.includes(col)) {
      const more = col.needPx - col.floorPx
      widths.set(
        col.id,
        `calc(${px(col.floorPx)} + clamp(0px, ${room}, ${px(fitNeed)})${part(more, fitNeed)})`
      )
    } else {
      widths.set(col.id, px(col.floorPx))
    }
  }
  return widths
}

/** `widthsOf` for a set of columns (all of them, less `hiddenIds`). */
export function columnWidths(
  columns: readonly ColumnBudgetItem[],
  options?: { rootFontPx?: number; hiddenIds?: ReadonlySet<string> }
): ReadonlyMap<string, string> {
  return widthsOf(
    sizeColumns(columns, rootFontOf(options?.rootFontPx)).filter(
      (col) => !options?.hiddenIds?.has(col.id)
    )
  )
}

function rootFontOf(value: number | undefined): number {
  return value && Number.isFinite(value) && value > 0 ? value : 16
}

/**
 * Pure width-budget solver shared across `ListTable` and `DataTable`:
 * 1. Filters columns by `@container/table` priority thresholds (`600 / 840 / 1080px`)
 *    and legacy responsive CSS classes (`hidden sm/md/lg/xl:table-cell`).
 * 2. Retains at least one usable data column if all columns were hidden by
 *    responsive thresholds (so rows and `RowLink` never vanish).
 * 3. Scales Tailwind `w-*` / `rem` widths, menu width (`2.75rem`), and the
 *    Select Mode checkbox (`2.5rem`) against the live `rootFontPx`.
 * 4. Sheds lowest-priority (highest priority number, rightmost first) droppable
 *    columns (`priority >= 2` or legacy responsive) whenever remaining columns
 *    would crush below their floors.
 * 5. If remaining essential columns still exceed `containerWidth`, enables the
 *    documented horizontal-scroll fallback (`overflowFallback: true`, `minTableWidth`).
 */
export function resolveTableColumnBudget(
  columns: readonly ColumnBudgetItem[],
  containerWidth: number | null,
  extraOrOptions: number | ColumnBudgetOptions = 0
): TableColumnBudgetResult {
  const opts: ColumnBudgetOptions =
    typeof extraOrOptions === "number"
      ? { extraFixedPx: extraOrOptions }
      : extraOrOptions
  const rootFontPx = rootFontOf(opts.rootFontPx)
  const selectPx = opts.selectColumn ? SELECT_COLUMN_REM * rootFontPx : 0
  const extraFixedPx = (opts.extraFixedPx ?? 0) + selectPx
  const viewportWidth = opts.viewportWidth ?? null

  if (containerWidth === null || containerWidth <= 0) {
    return {
      measured: false,
      containerWidth: null,
      rootFontPx,
      hiddenIds: new Set<string>(),
      overflowFallback: false,
      minTableWidth: null,
    }
  }

  const entries = sizeColumns(columns, rootFontPx)

  const hiddenIds = new Set<string>()
  const active = entries.filter((entry) => {
    if (containerWidth < PRIORITY_MIN_WIDTH[entry.priority]) {
      hiddenIds.add(entry.id)
      return false
    }
    if (entry.legacy.alwaysHidden) {
      hiddenIds.add(entry.id)
      return false
    }
    if (
      entry.legacy.containerMinPx !== null &&
      containerWidth < entry.legacy.containerMinPx
    ) {
      hiddenIds.add(entry.id)
      return false
    }
    if (
      entry.legacy.viewportMinPx !== null &&
      viewportWidth !== null &&
      viewportWidth < entry.legacy.viewportMinPx
    ) {
      hiddenIds.add(entry.id)
      return false
    }
    return true
  })

  // Guarantee at least one usable data column stays visible when all columns
  // are responsive (prevents zero-cell rows and vanished row links).
  if (active.length === 0 && entries.length > 0) {
    const retained =
      entries.find((e) => !e.isMenu && !e.legacy.alwaysHidden) ??
      entries.find((e) => !e.legacy.alwaysHidden) ??
      entries[0]
    hiddenIds.delete(retained.id)
    active.push(retained)
  }

  // Shed droppable (priority >= 2 or legacy-responsive) columns until every
  // remaining column meets its minimum readable width floor.
  while (
    active.length > 1 &&
    requiredTableWidth(active, extraFixedPx) > containerWidth
  ) {
    let dropIndex = -1
    for (let i = 0; i < active.length; i++) {
      const candidate = active[i]
      const droppable =
        candidate.hideable &&
        (candidate.priority >= 2 || candidate.isLegacyResponsive)
      if (!droppable) continue
      const candidateRank =
        candidate.priority >= 2 ? candidate.priority : 2
      const bestRank =
        dropIndex === -1
          ? -1
          : active[dropIndex].priority >= 2
            ? active[dropIndex].priority
            : 2
      if (
        dropIndex === -1 ||
        candidateRank > bestRank ||
        (candidateRank === bestRank &&
          candidate.order > active[dropIndex].order)
      ) {
        dropIndex = i
      }
    }
    if (dropIndex === -1) break
    const [dropped] = active.splice(dropIndex, 1)
    hiddenIds.add(dropped.id)
  }

  const finalRequired = requiredTableWidth(active, extraFixedPx)
  const overflowFallback = finalRequired > containerWidth

  return {
    measured: true,
    containerWidth,
    rootFontPx,
    hiddenIds,
    overflowFallback,
    minTableWidth: overflowFallback ? Math.ceil(finalRequired) : null,
  }
}

/**
 * Computes the exact minimum `@container/table` width (`revealPx`) at which
 * `resolveTableColumnBudget` keeps each droppable column visible (at default
 * `rootFontPx = 16`).
 *
 * Used during SSR (before client `ResizeObserver` measurement) to emit scoped
 * `@container table (min-width: <revealPx>px)` CSS rules for columns whose
 * width-budget floor exceeds their static `priority` breakpoint (`600/840/1080`),
 * eliminating column-count & column-width jumps on hard reload.
 */
export function computeColumnRevealBreakpoints(
  columns: readonly ColumnBudgetItem[],
  options?: { extraFixedPx?: number; selectColumn?: boolean; rootFontPx?: number }
): ReadonlyMap<
  string,
  { ownMinPx: number; revealPx: number; viewportMinPx: number | null }
> {
  const rootFontPx = rootFontOf(options?.rootFontPx)
  const selectPx = options?.selectColumn ? SELECT_COLUMN_REM * rootFontPx : 0
  const extraFixedPx = (options?.extraFixedPx ?? 0) + selectPx
  const entries = sizeColumns(columns, rootFontPx).map((col) => ({
    ...col,
    ownMinPx: Math.max(
      PRIORITY_MIN_WIDTH[col.priority],
      col.legacy.containerMinPx ?? 0
    ),
  }))

  const active = entries.filter((e) => !e.legacy.alwaysHidden)
  const result = new Map<
    string,
    { ownMinPx: number; revealPx: number; viewportMinPx: number | null }
  >()

  while (active.length > 1) {
    let dropIndex = -1
    for (let i = 0; i < active.length; i++) {
      const candidate = active[i]
      const droppable =
        candidate.hideable &&
        (candidate.priority >= 2 || candidate.isLegacyResponsive)
      if (!droppable) continue
      const candidateRank =
        candidate.priority >= 2 ? candidate.priority : 2
      const bestRank =
        dropIndex === -1
          ? -1
          : active[dropIndex].priority >= 2
            ? active[dropIndex].priority
            : 2
      if (
        dropIndex === -1 ||
        candidateRank > bestRank ||
        (candidateRank === bestRank &&
          candidate.order > active[dropIndex].order)
      ) {
        dropIndex = i
      }
    }
    if (dropIndex === -1) break
    const req = Math.ceil(requiredTableWidth(active, extraFixedPx))
    const [dropped] = active.splice(dropIndex, 1)
    result.set(dropped.id, {
      ownMinPx: dropped.ownMinPx,
      revealPx: Math.max(dropped.ownMinPx, req),
      viewportMinPx: dropped.legacy.viewportMinPx,
    })
  }

  return result
}

function escapeCssAttr(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

/**
 * Builds a minimal scoped `<style>` string for SSR first paint so columns that
 * `resolveTableColumnBudget` will shed above their static priority threshold
 * stay hidden from frame 0, preventing column-width jumps on hydration.
 */
export function buildTableBudgetCss(
  scopeId: string,
  columns: readonly ColumnBudgetItem[],
  options?: { extraFixedPx?: number; selectColumn?: boolean }
): string {
  const breakpoints = computeColumnRevealBreakpoints(columns, options)
  const scope = escapeCssAttr(scopeId)
  const rules: string[] = []
  for (const [colId, { ownMinPx, revealPx, viewportMinPx }] of breakpoints) {
    if (revealPx <= ownMinPx) continue
    const col = escapeCssAttr(colId)
    const sel = `[data-table-budget="${scope}"] :is(th,td)[data-col-id="${col}"]`
    const colSel = `[data-table-budget="${scope}"] col[data-col-id="${col}"]`
    const revealRule = `@container table (min-width:${revealPx}px){${sel}{display:table-cell}}`
    const colRevealRule = `@container table (min-width:${revealPx}px){${colSel}{display:table-column}}`
    rules.push(
      viewportMinPx !== null
        ? `${sel}{display:none}@media (min-width:${viewportMinPx}px){${revealRule}}${colSel}{display:none}@media (min-width:${viewportMinPx}px){${colRevealRule}}`
        : `${sel}{display:none}${revealRule}${colSel}{display:none}${colRevealRule}`
    )
  }
  return rules.join("")
}

/**
 * The rules that give a table's columns their widths (`widthsOf`), one set
 * per set of columns its width can show. Plain CSS, so the server's first
 * paint, the page after hydration and every frame of a resize agree.
 *
 * It also hides the arrows of the columns that are not the sort
 * (`--idle-arrow`, sort-head.tsx) while the table is too narrow to show
 * everything it holds.
 */
export function buildColumnWidthCss(
  scopeId: string,
  columns: readonly ColumnBudgetItem[],
  options?: {
    rootFontPx?: number
    /** The columns known to be hidden, once the table has been measured. */
    hiddenIds?: ReadonlySet<string>
  }
): string {
  const rootFontPx = rootFontOf(options?.rootFontPx)
  const sized = sizeColumns(columns, rootFontPx)
  const scope = `[data-table-budget="${escapeCssAttr(scopeId)}"]`
  const widthRule = (id: string, width: string) =>
    `${scope} col[data-col-id="${escapeCssAttr(id)}"]{width:${width}}`

  // Columns hidden by viewport classes: which ones show is not known until
  // the table is measured.
  const byViewport = sized.some(
    (col) => col.legacy.viewportMinPx !== null || col.legacy.alwaysHidden
  )
  if (byViewport && !options?.hiddenIds)
    return sized
      .filter((col) => col.kind === "fixed")
      .map((col) => widthRule(col.id, px(col.floorPx)))
      .join("")

  const steps = new Map<number, ReadonlySet<string>>()
  if (byViewport) steps.set(0, options?.hiddenIds ?? new Set())
  else {
    const reveals = computeColumnRevealBreakpoints(columns, { rootFontPx })
    const revealOf = (col: SizedColumn) =>
      reveals.get(col.id)?.revealPx ?? PRIORITY_MIN_WIDTH[col.priority]
    const at = new Set([0, ...sized.map(revealOf)])
    for (const from of [...at].sort((a, b) => a - b))
      steps.set(
        from,
        new Set(
          sized.filter((col) => revealOf(col) > from).map((col) => col.id)
        )
      )
  }

  const css: string[] = []
  const current = new Map<string, string>()
  const froms = [...steps.keys()]
  froms.forEach((from, index) => {
    const hidden = steps.get(from)!
    const active = sized.filter((col) => !hidden.has(col.id))
    const rules: string[] = []
    for (const [id, width] of widthsOf(active, "var(--table-w, 100cqw)")) {
      if (current.get(id) === width) continue
      current.set(id, width)
      rules.push(widthRule(id, width))
    }
    const roomy = Math.ceil(
      active.reduce((total, col) => total + col.needPx, 0)
    )
    const next = froms[index + 1] ?? Infinity
    rules.push(`${scope} thead{--idle-arrow:0}`)
    css.push(atWidth(from, rules.join("")))
    if (roomy < next)
      css.push(
        atWidth(Math.max(from, roomy), `${scope} thead{--idle-arrow:0.6}`)
      )
  })
  return css.join("")
}

function atWidth(minPx: number, rules: string): string {
  return minPx > 0 ? `@container table (min-width:${minPx}px){${rules}}` : rules
}

/**
 * Inline `style` for a `<th>` of a table whose widths the kit does not lay
 * out (`fixedLayout={false}`): a widthless menu column's `2.75rem`, and a
 * `minWidth` over a narrower `width` class. Elsewhere `buildColumnWidthCss`
 * does both.
 */
export function columnHeadStyle(
  col: {
    width?: string
    className?: string
    minWidth?: number
    cellKind?: "menu" | "text"
  },
  rootFontPx = 16
): React.CSSProperties | undefined {
  const fixedPx = parseWidthClassPx(col.width, col.className, rootFontPx)
  if (col.minWidth !== undefined && fixedPx !== null && col.minWidth > fixedPx) {
    return { width: col.minWidth }
  }
  if (col.cellKind === "menu" && fixedPx === null) {
    const menuPx = DEFAULT_MENU_REM * rootFontPx
    return {
      width:
        col.minWidth !== undefined && col.minWidth > menuPx
          ? col.minWidth
          : `${DEFAULT_MENU_REM}rem`,
    }
  }
  return undefined
}

/**
 * Composes SSR responsive visibility classes for a `<col>` element before JS
 * column budgeting removes hidden columns from the DOM.
 */
export function tableColClass({
  priority,
  className,
}: {
  priority?: ColumnPriority
  className?: string
}): string {
  const parts: string[] = []
  if (priority && COL_PRIORITY_CLASS[priority]) {
    parts.push(COL_PRIORITY_CLASS[priority])
  }
  if (className) {
    const tokens = className.trim().split(/\s+/)
    if (tokens.includes("hidden")) {
      parts.push("hidden")
      for (const token of tokens) {
        if (LEGACY_COL_VISIBILITY[token]) {
          parts.push(LEGACY_COL_VISIBILITY[token])
        }
      }
    }
  }
  return cn(...parts)
}

/**
 * Composes responsive priority and width utility classes for a `<th>` header
 * (omits cell wrapping so single-line `h-9` headers stay `whitespace-nowrap`).
 */
export function tableHeadClass({
  priority,
  width,
  className,
  omitPriority,
}: {
  priority?: ColumnPriority
  width?: string
  className?: string
  /** Set true once JS column budgeting owns visibility (avoids subpixel/legacy CSS disagreement). */
  omitPriority?: boolean
}): string {
  const cleanClass = omitPriority
    ? stripLegacyVisibilityClasses(className)
    : className
  return cn(
    omitPriority ? "" : columnPriorityClass(priority),
    width === FIT_WIDTH ? "" : width,
    cleanClass
  )
}

/**
 * Composes responsive priority, wrapping, and width utility classes for a
 * `<td>` body cell in `ListColumn` or `DataTable` column `meta`.
 */
export function tableColumnClass({
  priority,
  wrap,
  width,
  className,
  omitPriority,
}: {
  priority?: ColumnPriority
  wrap?: ColumnWrap
  width?: string
  className?: string
  /** Set true once JS column budgeting owns visibility (avoids subpixel/legacy CSS disagreement). */
  omitPriority?: boolean
}): string {
  const cleanClass = omitPriority
    ? stripLegacyVisibilityClasses(className)
    : className
  return cn(
    omitPriority ? "" : columnPriorityClass(priority),
    columnWrapClass(wrap),
    width === FIT_WIDTH ? "" : width,
    cleanClass
  )
}
