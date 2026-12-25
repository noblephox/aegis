"use client"

import { isValidElement, useEffect, useId, useRef, useState } from "react"
import {
  ArrowUpDownIcon,
  Columns3Icon,
  ListChecksIcon,
  RotateCcwIcon,
} from "lucide-react"

import { tableHome } from "@/components/kit/bulk-bar"
import { CutText } from "@/components/kit/cut-text"
import { FilterField } from "@/components/kit/filter-bar"
import { formBarPadding } from "@/components/kit/form-bar"
import { SelectField } from "@/components/kit/select-field"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ColumnVisibility } from "@/hooks/use-column-visibility"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useMenuPoint, type MenuPoint } from "@/hooks/use-menu-point"
import { num, plural } from "@/lib/format"
import { DURATION } from "@/lib/motion"
import { cn } from "@/lib/utils"

/**
 * Standalone "Columns" dropdown button (kept available for custom toolbars).
 * Tables themselves open `ColumnsContextMenu` on right-clicking the table header.
 */
export function ColumnsMenu({
  visibility,
  className,
}: {
  visibility: ColumnVisibility
  className?: string
}) {
  const hiddenCount = visibility.hidden.size
  const [collisionPadding, setCollisionPadding] = useState({
    top: 8,
    right: 8,
    bottom: 8,
    left: 8,
  })
  return (
    <DropdownMenu
      onOpenChange={(next) => {
        if (!next) return
        const pad = formBarPadding()
        setCollisionPadding((prev) => (prev.bottom === pad.bottom ? prev : pad))
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            variant={hiddenCount > 0 ? "set" : "outline"}
            data-slot="columns-trigger"
            data-active={hiddenCount > 0 ? "true" : undefined}
            className={cn(
              "shrink-0",

              className
            )}
            aria-label={
              hiddenCount
                ? `Columns, ${num(hiddenCount)} hidden`
                : "Columns, all shown"
            }
          />
        }
      >
        <Columns3Icon data-icon="inline-start" aria-hidden />
        Columns
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={collisionPadding}
        className="w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-52"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show columns</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <ColumnItems visibility={visibility} />
        </DropdownMenuGroup>
        {visibility.customised ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={visibility.reset}>
              <RotateCcwIcon aria-hidden />
              Reset columns
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export type ColumnsMenuPoint = MenuPoint

const enabledBoxes = (menu: HTMLElement) =>
  Array.from(
    menu.querySelectorAll<HTMLElement>(
      '[role="checkbox"]:not([aria-disabled="true"])'
    )
  )

/**
 * Columns menu opened from a table's `<thead>` header row (right-click or
 * Shift+F10 / ContextMenu) or from the keyboard/touch trigger in `TableFooter`.
 * Contains ONLY column visibility checkboxes: no sorting, spacing, or Reset
 * controls (column reset lives in `TableFooter`).
 *
 * The shared menu, opened at a point: its motion, row height and width. It is
 * a set of settings rather than commands, so it is announced as a dialog of
 * checkboxes, and Tab moves between them like the arrow keys.
 */
export function ColumnsContextMenu({
  open,
  onClose,
  visibility,
  noRoom,
}: {
  /** Null closes it. */
  open: ColumnsMenuPoint | null
  onClose: () => void
  visibility: ColumnVisibility
  /** Ticked columns the table is too narrow for: their rows say so. */
  noRoom?: ReadonlySet<string>
}) {
  const popup = useRef<HTMLDivElement>(null)
  // Where it was opened, kept while it animates closed.
  const [point, setPoint] = useState(open)
  if (open && open !== point) setPoint(open)
  const isOpen = Boolean(open && visibility.columns.length > 0)
  const anchor = useMenuPoint({ point, open: isOpen, popup, onClose })
  const [collisionPadding, setCollisionPadding] = useState({
    top: 8,
    right: 8,
    bottom: 8,
    left: 8,
  })
  useIsomorphicLayoutEffect(() => {
    if (!isOpen) return
    const pad = formBarPadding()
    setCollisionPadding((prev) => (prev.bottom === pad.bottom ? prev : pad))
  }, [isOpen, point])

  return (
    <DropdownMenu
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      // A right-click on another head while it is open moves it there.
      modal={false}
    >
      <DropdownMenuContent
        ref={popup}
        role="dialog"
        aria-label="Show columns"
        data-columns-menu=""
        anchor={anchor}
        sideOffset={0}
        collisionPadding={collisionPadding}
        className="w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-52"
        // Opened from the keyboard, start on the first box, not the frame.
        onFocus={(event) => {
          if (event.target !== event.currentTarget) return
          if (!event.currentTarget.matches(":focus-visible")) return
          enabledBoxes(event.currentTarget)[0]?.focus()
        }}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return
          event.preventDefault()
          // The shared menu's own Shift+Tab closes it.
          event.preventBaseUIHandler()
          const items = enabledBoxes(event.currentTarget)
          const at = items.indexOf(document.activeElement as HTMLElement)
          const step = event.shiftKey ? (at < 0 ? 0 : -1) : 1
          items.at((at + step) % items.length)?.focus()
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show columns</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <ColumnItems
            visibility={visibility}
            noRoom={noRoom}
            role="checkbox"
          />
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * One checkbox per column; toggling keeps the menu open. A tick means wanted:
 * one that the table has no room for keeps it and says "No room". The words
 * always take their place, so the menu is as wide with them as without.
 */
function ColumnItems({
  visibility,
  noRoom,
  role,
}: {
  visibility: ColumnVisibility
  noRoom?: ReadonlySet<string>
  role?: "checkbox"
}) {
  return visibility.columns.map((column) => (
    <DropdownMenuCheckboxItem
      key={column.id}
      role={role}
      look="box"
      checked={visibility.isVisible(column.id)}
      disabled={column.hideable === false}
      closeOnClick={false}
      onCheckedChange={(checked) => visibility.setVisible(column.id, checked)}
    >
      <CutText>{column.label}</CutText>
      {noRoom ? (
        <>
          {" "}
          <DropdownMenuShortcut
            className={cn(
              !(visibility.isVisible(column.id) && noRoom.has(column.id)) &&
                "invisible"
            )}
          >
            No room
          </DropdownMenuShortcut>
        </>
      ) : null}
    </DropdownMenuCheckboxItem>
  ))
}

/**
 * What sits above a table (ListTable and DataTable draw it):
 * strictly `filters` (a FilterBar) — clean of pagination, Select, and Columns
 * chrome — plus an optional mobile-only control (e.g. phone Sort select).
 */
export function TableStrip({
  filters,
  view,
  viewAlways = false,
  className,
}: {
  filters?: React.ReactNode
  /** Optional mobile-only control (e.g. phone Sort select). */
  view?: React.ReactNode
  /** Entry cards have no column heads: from `sm` the control stands at the filters' right. */
  viewAlways?: boolean
  className?: string
}) {
  if (!filters && !view) return null
  return (
    <div
      data-slot="table-strip"
      className={cn(
        "grid min-w-0 gap-2",
        viewAlways
          ? "sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
          : !filters && "sm:hidden",
        className
      )}
    >
      {filters ? (
        <div data-slot="table-filters" className="min-w-0">
          {filters}
        </div>
      ) : null}
      {view ? (
        <div
          data-slot="table-mobile-controls"
          className={cn(
            "flex min-w-0 items-center gap-2 empty:hidden",
            viewAlways ? "sm:col-start-2" : "sm:hidden"
          )}
        >
          {view}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Whether a list gets a `SortSelect`: not where the list itself has one row or
 * none. While a filter or a search is set it stays, whatever they leave, so
 * the rows under it never jump; so it does where the filters stand outside the
 * list (`steady`) or do not say how many are set (`active`).
 */
export function hasOrder({
  total,
  loading,
  filters,
  steady = false,
  searched = false,
}: {
  total: number
  loading: boolean
  filters?: React.ReactNode
  steady?: boolean
  /** The list's own search text is set (`globalFilter`). */
  searched?: boolean
}) {
  if (loading || total > 1 || searched) return true
  return isValidElement<{ active?: number }>(filters)
    ? filters.props.active !== 0
    : steady
}

/**
 * The sort where there are no column heads to click (phone rows, entry
 * cards): a pill of the filters' family. The order the list opens with
 * (`defaultValue`) is not a choice someone made: the pill reads "Sort", and
 * the list marks that order. Another order shows in the pill, and its × goes
 * back.
 */
export function SortSelect({
  options,
  fallbackOptions,
  value,
  defaultValue = "none",
  onChange,
}: {
  options: { value: string; label: string }[]
  fallbackOptions?: { value: string; label: string }[]
  value: string | undefined
  defaultValue?: string
  onChange: (value: string) => void
}) {
  const id = useId()
  const current = !value || value === "none" ? defaultValue : value
  const known = options.some((option) => option.value === current)
  const shown = known
    ? options
    : [
        ...options,
        {
          value: current,
          label:
            fallbackOptions?.find((option) => option.value === current)
              ?.label ?? "Custom",
        },
      ]
  const sorted = current !== defaultValue
  return (
    <FilterField
      id={id}
      label="Sort"
      active={sorted}
      onClear={
        options.some((option) => option.value === defaultValue)
          ? () => onChange(defaultValue)
          : undefined
      }
    >
      <SelectField
        id={id}
        labelledBy={`${id}-label`}
        icon={<ArrowUpDownIcon aria-hidden />}
        value={current}
        onValueChange={onChange}
        options={shown}
        searchAt={Infinity}
      />
    </FilterField>
  )
}

const RESET_PILL_EXIT_MS = DURATION.base

/**
 * What sits directly under a table's `.surface` card — a balanced 3-zone row:
 * - Left: columns reset pill (plus optional `summary` for unpaged tables, and
 * sr-only keyboard/touch Columns & Select triggers invisible to desktop mouse)
 * - Center: `pager` (`‹ 1–20 of 48 ›`)
 * - Right: `rowsPerPage` selector (`20 / page ▾`)
 * When none of these can be pressed (single-page table with no interactive
 * controls), the row collapses to `sr-only` on desktop mouse and on phone
 * (`hideColumnsOnMobile`), keeping any one-page summary readable to assistive
 * tech without leaving a floating row between sections.
 */
export function TableFooter({
  pager,
  rowsPerPage,
  summary,
  visibility,
  onOpenColumns,
  columnsOpen = false,
  onToggleSelect,
  selectMode = false,
  selectLabel = "Select",
  hideColumnsOnMobile = false,
  className,
}: {
  pager?: React.ReactNode
  rowsPerPage?: React.ReactNode
  summary?: React.ReactNode
  visibility?: ColumnVisibility
  /** Keyboard/touch trigger for `ColumnsContextMenu` (sr-only on desktop mouse). */
  onOpenColumns?: (anchor: HTMLElement) => void
  /** Whether `ColumnsContextMenu` is currently open from this footer's Columns trigger. */
  columnsOpen?: boolean
  /** Keyboard/touch trigger for Select Mode (sr-only on desktop mouse). */
  onToggleSelect?: () => void
  /** Whether Select Mode is currently active. */
  selectMode?: boolean
  /** Accessible label for entering Select Mode (default `"Select"`). */
  selectLabel?: string
  /** Hide the Columns and Select controls below `sm` when a mobile list replaces the table. */
  hideColumnsOnMobile?: boolean
  className?: string
}) {
  const hiddenCount = visibility?.hidden.size ?? 0
  const showResetPill = Boolean(visibility?.customised)
  const [resetPillRendered, setResetPillRendered] = useState(showResetPill)
  const [animateResetIn, setAnimateResetIn] = useState(false)
  const [prevShowReset, setPrevShowReset] = useState(showResetPill)
  const [lastHiddenCount, setLastHiddenCount] = useState(hiddenCount)
  if (showResetPill !== prevShowReset) {
    setPrevShowReset(showResetPill)
    if (showResetPill) {
      setResetPillRendered(true)
      setAnimateResetIn(true)
    }
  }
  if (showResetPill && hiddenCount !== lastHiddenCount) {
    setLastHiddenCount(hiddenCount)
  }
  useEffect(() => {
    if (showResetPill || !resetPillRendered) return
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const timer = window.setTimeout(
      () => setResetPillRendered(false),
      reduced ? 0 : RESET_PILL_EXIT_MS
    )
    return () => window.clearTimeout(timer)
  }, [showResetPill, resetPillRendered])

  const shownHiddenCount = showResetPill ? hiddenCount : lastHiddenCount
  const showColumnsAction = Boolean(
    onOpenColumns && visibility && visibility.columns.length > 0
  )
  const showSelectAction = Boolean(onToggleSelect)
  const hasVisibleLeft = Boolean(summary || resetPillRendered)
  const hasAnyLeft = Boolean(
    hasVisibleLeft || showColumnsAction || showSelectAction
  )
  if (!pager && !rowsPerPage && !hasAnyLeft) return null

  return (
    <div
      className={cn(
        "@container/foot min-w-0",
        // With nothing to press (one page, no hidden columns) a lone count
        // would float between two sections: with a mouse on desktop — and on
        // phones where column/select controls live out of the footer — the row
        // collapses to sr-only, gap included. Keyboard focus opens it again.
        "sm:pointer-fine:not-has-[[data-pager],[data-slot=page-size-select],[data-slot=columns-hidden-pill],[aria-expanded=true],:focus-visible]:sr-only",
        hideColumnsOnMobile &&
          "max-sm:not-has-[[data-pager],[data-slot=page-size-select],:focus-visible]:sr-only"
      )}
    >
      <div
        data-slot="table-foot"
        className={cn(
          "flex min-w-0 flex-wrap items-center justify-between gap-2 empty:hidden @max-[420px]/foot:gap-1.5 @[620px]/foot:grid @[620px]/foot:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @[620px]/foot:items-center pointer-coarse:min-h-10",
          pager || rowsPerPage || hasVisibleLeft
            ? "min-h-8"
            : "min-h-0 focus-within:min-h-8 has-[[aria-expanded=true]]:min-h-8",
          className
        )}
      >
        <div
          data-slot="table-foot-meta"
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-2 @[620px]/foot:col-start-1 @[620px]/foot:justify-self-start",
            !hasAnyLeft && "hidden @[620px]/foot:flex",
            hasAnyLeft &&
              !hasVisibleLeft &&
              "@max-[620px]/foot:pointer-fine:not-focus-within:not-has-[[aria-expanded=true]]:sr-only",
            hasAnyLeft && !summary && hideColumnsOnMobile && "max-sm:hidden"
          )}
        >
          {summary ? (
            <span
              data-slot="table-summary"
              className="pl-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
            >
              {summary}
            </span>
          ) : null}
          {resetPillRendered ? (
            <Button
              type="button"
              variant="set"
              data-slot="columns-hidden-pill"
              data-state={showResetPill ? "open" : "closed"}
              aria-hidden={!showResetPill || undefined}
              inert={!showResetPill || undefined}
              onClick={(event) => {
                const home = tableHome(event.currentTarget)
                visibility?.reset()
                home?.focus({ preventScroll: true })
              }}
              aria-label={
                shownHiddenCount > 0
                  ? `Reset columns (${plural(shownHiddenCount, "column")} hidden)`
                  : "Reset columns to default"
              }
              title="Reset columns to default"
              className={cn(
                "transition-[color,background-color,border-color,box-shadow,opacity,scale]",
                showResetPill
                  ? animateResetIn && "starting:scale-95 starting:opacity-0"
                  : "pointer-events-none scale-95 opacity-0",
                hideColumnsOnMobile && "max-sm:hidden"
              )}
            >
              <Columns3Icon
                data-icon="inline-start"
                className="size-4 text-muted-foreground transition-colors duration-150 ease-out group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground"
                aria-hidden
              />
              <span className="tabular-nums">
                {shownHiddenCount > 0
                  ? `${plural(shownHiddenCount, "col")} hidden`
                  : "Default columns"}
              </span>
              <RotateCcwIcon
                data-icon="inline-end"
                className="size-4 text-muted-foreground transition-colors duration-150 ease-out group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground"
                aria-hidden
              />
            </Button>
          ) : null}
          {showSelectAction ? (
            <Button
              type="button"
              variant={selectMode ? "set" : "outline"}
              data-slot="table-foot-select"
              aria-pressed={selectMode}
              aria-label={selectMode ? "Exit select mode" : selectLabel}
              onClick={onToggleSelect}
              className={cn(
                "sr-only absolute h-px w-px border-0 p-0 focus-visible:not-sr-only focus-visible:relative focus-visible:h-8 focus-visible:w-auto focus-visible:min-w-[5.25rem] focus-visible:border focus-visible:pr-2.5 focus-visible:pl-2 focus-visible:whitespace-nowrap pointer-coarse:not-sr-only pointer-coarse:relative pointer-coarse:h-10 pointer-coarse:w-auto pointer-coarse:min-w-[5.25rem] pointer-coarse:border pointer-coarse:pr-2.5 pointer-coarse:pl-2 pointer-coarse:whitespace-nowrap pointer-coarse:focus-visible:h-10",
                // On a phone it stands over the list. The server does not know
                // the width and sends this one too.
                hideColumnsOnMobile && "max-sm:hidden"
              )}
            >
              <ListChecksIcon
                data-icon="inline-start"
                className={cn(
                  "text-muted-foreground transition-colors duration-150 ease-out group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground",
                  selectMode && "text-foreground"
                )}
                aria-hidden
              />
              <span>{selectMode ? "Done" : selectLabel}</span>
            </Button>
          ) : null}
          {showColumnsAction ? (
            <Button
              type="button"
              variant="outline"
              data-slot="table-foot-columns"
              aria-haspopup="dialog"
              aria-expanded={columnsOpen || undefined}
              onClick={(event) => onOpenColumns?.(event.currentTarget)}
              className={cn(
                "sr-only absolute h-px w-px border-0 p-0 focus-visible:not-sr-only focus-visible:relative focus-visible:h-8 focus-visible:w-auto focus-visible:border focus-visible:pr-2.5 focus-visible:pl-2 focus-visible:whitespace-nowrap aria-expanded:not-sr-only aria-expanded:relative aria-expanded:h-8 aria-expanded:w-auto aria-expanded:border aria-expanded:pr-2.5 aria-expanded:pl-2 aria-expanded:whitespace-nowrap pointer-coarse:not-sr-only pointer-coarse:relative pointer-coarse:h-10 pointer-coarse:w-auto pointer-coarse:border pointer-coarse:pr-2.5 pointer-coarse:pl-2 pointer-coarse:whitespace-nowrap pointer-coarse:focus-visible:h-10 pointer-coarse:aria-expanded:h-10",
                hideColumnsOnMobile && "max-sm:hidden"
              )}
            >
              <Columns3Icon
                data-icon="inline-start"
                className="text-muted-foreground transition-colors duration-150 ease-out group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground group-not-disabled/button:group-not-aria-disabled/button:group-aria-expanded/button:text-foreground"
                aria-hidden
              />
              <span>Columns</span>
            </Button>
          ) : null}
        </div>
        <div
          data-slot="table-foot-center"
          className={cn(
            "flex shrink-0 items-center not-has-[:not([hidden])]:hidden @[620px]/foot:col-start-2 @[620px]/foot:flex @[620px]/foot:justify-self-center",
            !pager && "hidden @[620px]/foot:flex"
          )}
        >
          {pager}
        </div>
        <div
          data-slot="table-foot-end"
          className={cn(
            "flex shrink-0 items-center @[620px]/foot:col-start-3 @[620px]/foot:justify-self-end",
            !rowsPerPage && "hidden @[620px]/foot:flex"
          )}
        >
          {rowsPerPage}
        </div>
      </div>
    </div>
  )
}
