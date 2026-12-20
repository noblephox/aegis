"use client"

import {
  Children,
  Fragment,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { ListFilterIcon, RotateCcwIcon } from "lucide-react"

import {
  FilterFieldContext,
  FilterResetContext,
  FilterSheetContext,
} from "@/components/kit/filter-context"
import { ClearButton } from "@/components/kit/search-input"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { cn } from "@/lib/utils"

export {
  FILTER_BARE,
  FilterFieldContext,
  FilterResetContext,
  FilterSheetContext,
  useFilterField,
  type FilterFieldState,
} from "@/components/kit/filter-context"

const RESET_EXIT_MS = 150
const SM_QUERY = "(min-width: 640px)"
/**
 * A phone held sideways (844x390): wide, but too short for rows of pills
 * over the table. It gets the phone strip too: search and Filters. The
 * classes below spell the same query: `[@media(max-height:500px)_and_(pointer:coarse)]:`.
 */
const SHORT_QUERY = "(max-height: 500px) and (pointer: coarse)"

function subscribeSm(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {}
  }
  const queries = [SM_QUERY, SHORT_QUERY].map((q) => window.matchMedia(q))
  queries.forEach((mql) => mql.addEventListener("change", onChange))
  return () =>
    queries.forEach((mql) => mql.removeEventListener("change", onChange))
}

/** Room for the pills: `sm` and up, and not a short touch screen. */
function getSmSnapshot() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true
  }
  return (
    window.matchMedia(SM_QUERY).matches &&
    !window.matchMedia(SHORT_QUERY).matches
  )
}

function getSmServerSnapshot() {
  return true
}

function useIsSmUp() {
  return useSyncExternalStore(subscribeSm, getSmSnapshot, getSmServerSnapshot)
}

/** The pill every filter shares: one h-8 frame (h-10 on coarse pointers), with a stronger edge when set. */
const PILL =
  "inline-flex h-8 max-w-full min-w-0 items-center rounded-lg border bg-clip-padding text-sm whitespace-nowrap shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] pointer-coarse:h-10"
const PILL_OFF =
  "border-input bg-control text-muted-foreground not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:hover:text-foreground not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:has-[[aria-expanded=true]]:text-foreground not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:hover:bg-control-hover not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:has-[[aria-expanded=true]]:bg-control-hover"
// Over its ×, the pill stays lit and the × takes one step more.
const PILL_ON =
  "border-control-set-line bg-control-set font-medium text-foreground not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:hover:bg-control-set-hover not-has-[:disabled]:not-has-[[aria-disabled=true]]:not-has-[[data-disabled]:not([data-disabled=false])]:has-[[aria-expanded=true]]:bg-control-set-hover"
// Disabled pills (active or unset) normalize to border-input with a single disabled opacity.
const PILL_DISABLED =
  "has-[:disabled]:cursor-not-allowed has-[:disabled]:border-input has-[:disabled]:opacity-(--disabled-opacity) has-[:disabled]:**:disabled:opacity-100 has-[[aria-disabled=true]]:cursor-not-allowed has-[[aria-disabled=true]]:border-input has-[[aria-disabled=true]]:opacity-(--disabled-opacity) has-[[aria-disabled=true]]:**:aria-disabled:opacity-100 has-[[data-disabled]:not([data-disabled=false])]:cursor-not-allowed has-[[data-disabled]:not([data-disabled=false])]:border-input has-[[data-disabled]:not([data-disabled=false])]:opacity-(--disabled-opacity) has-[[data-disabled]:not([data-disabled=false])]:**:data-disabled:opacity-100"
// One ring: the × wears its own.
const PILL_FOCUS =
  "has-[:focus-visible:not([data-slot=filter-clear])]:border-ring has-[:focus-visible:not([data-slot=filter-clear])]:ring-3 has-[:focus-visible:not([data-slot=filter-clear])]:ring-halo"

/**
 * The small count on the phone "Filters" button: how many filters are set
 * behind it. Pinned to the button's corner, so it comes and goes without changing
 * the button's width (nothing beside it moves).
 */
function CountBadge({ count }: { count: number }) {
  const active = count > 0
  const [lastCount, setLastCount] = useState(count)
  if (active && count !== lastCount) setLastCount(count)
  const shownCount = active ? count : lastCount
  return (
    <span
      aria-hidden
      data-state={active ? "open" : "closed"}
      className={cn(
        "pointer-events-none absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-xs leading-none font-medium text-card tabular-nums transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
        active ? "scale-100 opacity-100" : "scale-50 opacity-0"
      )}
    >
      {shownCount > 0 ? shownCount : null}
    </span>
  )
}

/** Recursively flattens `React.Fragment` wrappers so grouped fields count and clear reliably. */
function flattenFields(children: React.ReactNode): React.ReactNode[] {
  const out: React.ReactNode[] = []
  Children.forEach(children, (child) => {
    if (isValidElement(child) && child.type === Fragment) {
      out.push(
        ...flattenFields(
          (child.props as { children?: React.ReactNode }).children
        )
      )
    } else if (
      child !== null &&
      child !== undefined &&
      typeof child !== "boolean"
    ) {
      out.push(child)
    }
  })
  return out
}

function isSet(child: React.ReactNode) {
  if (!isValidElement(child)) return false
  const props = child.props as { active?: boolean; checked?: boolean }
  return props.active === true || props.checked === true
}

function clearFieldChild(child: React.ReactNode): boolean {
  if (!isValidElement(child)) return false
  const props = child.props as {
    active?: boolean
    checked?: boolean
    onClear?: () => void
    onCheckedChange?: (checked: boolean) => void
  }
  if (props.active === true && typeof props.onClear === "function") {
    props.onClear()
    return true
  }
  if (props.checked === true && typeof props.onCheckedChange === "function") {
    props.onCheckedChange(false)
    return true
  }
  return false
}

/**
 * A list's filters, above the table (pass it to the table's `filters`).
 *
 * - Every filter is always on screen: `search` first, then the pills, and
 * when one row is not enough they wrap onto the next. Nothing hides behind
 * a "more" button.
 * - Each child is a `FilterField` (a pill that shows its label while unset,
 * and its value with its own × once set) or a `FilterToggle` (a checkbox
 * pill). There are no labels above and no summary row below: the pill is
 * the applied-filter chip. Pills are content-sized (`min-w-[104px]`) and
 * grow to fit their selected value.
 * - Below `sm` (a phone) the bar is the search and a "Filters" button, which
 * counts the set filters and opens them all in a bottom sheet.
 * - Different filters narrow together (AND); several picks in one filter mean
 * any of them (OR). There is no Any / All switch: a list that needs
 * precise queries uses `QueryFilters` (it can sit in this bar's place).
 * `lib/facets.ts` filters and counts that way.
 * - A filter is always a pill. No `Tabs`, `ToggleGroup`, `Segmented` or other
 * switcher in or beside the filter row: a list to pick from is a
 * `FilterField` + `MultiSelect`, and only what truly takes one value (a
 * preset, a chart's metric) a `SelectField`
 * (`e2e/table-rules.spec.ts` checks every route).
 * - `onClear` adds Reset (icon and label, the pills' frame) once any filter is
 * set (`active` overrides the count, e.g. to include the search). It is
 * pinned to the right end of the first row, and its place is kept whether
 * it shows or not, so a pill that would reach it wraps to the next row and
 * setting a filter never moves another.
 *
 * Children must be direct `FilterField` / `FilterToggle` elements: the bar
 * reads their `active` / `checked` to count the set ones.
 */
export function FilterBar({
  search,
  children,
  active,
  onClear,
  onClearFields,
  drawerResettable = false,
  reserveReset = true,
  className,
}: {
  /** The SearchInput (give it an `aria-label`). */
  search?: React.ReactNode
  children?: React.ReactNode
  /** How many filters are set, the search included. Defaults to the set fields. */
  active?: number
  onClear?: () => void
  /** Clears only the fields inside the phone drawer (leaving `search` outside intact). */
  onClearFields?: () => void
  /** Show the Drawer Reset button even when fields are incomplete/draft (e.g. QueryFilters draft chips). */
  drawerResettable?: boolean
  /** Keep Reset's row-1 slot reserved even while inactive so row 1 never shifts on first pick (default `true`). */
  reserveReset?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [resetSeq, setResetSeq] = useState(0)
  // Stay true through the drawer's 200ms exit transition so the row does not
  // remount duplicate DOM IDs while the portal is still animating out.
  const [drawerMounted, setDrawerMounted] = useState(false)
  const isDesktop = useIsSmUp()
  const [prevIsDesktop, setPrevIsDesktop] = useState(isDesktop)
  if (isDesktop !== prevIsDesktop) {
    setPrevIsDesktop(isDesktop)
    if (isDesktop && open) setOpen(false)
  }
  const title = useRef<HTMLHeadingElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const resetSlotRef = useRef<HTMLDivElement>(null)
  const sheetTriggerRef = useRef<HTMLButtonElement>(null)
  const resetRef = useRef<HTMLButtonElement>(null)
  const isDesktopRef = useRef(isDesktop)
  const wasDesktopRef = useRef(isDesktop)
  const openRef = useRef(open)
  const desktopFilterFocusedRef = useRef(false)
  const sheetTriggerFocusedRef = useRef(false)
  const focusBarOnDrawerCloseRef = useRef(false)

  useIsomorphicLayoutEffect(() => {
    const wasDesktop = wasDesktopRef.current
    const wasOpen = openRef.current
    isDesktopRef.current = isDesktop
    wasDesktopRef.current = isDesktop
    openRef.current = open
    if (open) focusBarOnDrawerCloseRef.current = false
    if (wasDesktop === isDesktop) return

    if (isDesktop) {
      if (wasOpen) {
        focusBarOnDrawerCloseRef.current = true
      } else if (sheetTriggerFocusedRef.current) {
        sheetTriggerFocusedRef.current = false
        const active = document.activeElement
        if (
          !active ||
          active === document.body ||
          active === document.documentElement ||
          active === sheetTriggerRef.current
        ) {
          barRef.current?.focus({ preventScroll: true })
        }
      }
    } else if (desktopFilterFocusedRef.current) {
      desktopFilterFocusedRef.current = false
      const active = document.activeElement
      if (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        active === resetRef.current
      ) {
        ;(sheetTriggerRef.current ?? barRef.current)?.focus({
          preventScroll: true,
        })
      }
    }
  }, [isDesktop, open])

  const fields = flattenFields(children)
  const fieldsActive = fields.filter(isSet).length
  const effectiveActive = active ?? fieldsActive
  const showReset = Boolean(onClear && effectiveActive >= 1)
  const [resetRendered, setResetRendered] = useState(showReset)
  const [animateResetIn, setAnimateResetIn] = useState(false)
  const [prevShowReset, setPrevShowReset] = useState(showReset)
  if (showReset !== prevShowReset) {
    setPrevShowReset(showReset)
    if (showReset) {
      setResetRendered(true)
      setAnimateResetIn(true)
    }
  }
  useEffect(() => {
    if (showReset || !resetRendered) return
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const timer = window.setTimeout(
      () => setResetRendered(false),
      reduced ? 0 : RESET_EXIT_MS
    )
    return () => window.clearTimeout(timer)
  }, [showReset, resetRendered])

  const showResetSlot = Boolean(onClear && (resetRendered || reserveReset))

  // Keep Reset pinned to the right edge of row 1 via CSS `order` without
  // padding the whole container (`pr-22`), so wrapped rows 2+ reclaim full width.
  useIsomorphicLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return

    const collectItems = () => {
      const items: HTMLElement[] = []
      for (const child of Array.from(bar.children)) {
        if (!(child instanceof HTMLElement)) continue
        const slot = child.dataset.slot
        if (slot === "filter-reset-slot" || slot === "filter-sheet-trigger")
          continue
        if (slot === "filter-pills") {
          for (const pill of Array.from(child.children)) {
            if (pill instanceof HTMLElement) items.push(pill)
          }
          continue
        }
        items.push(child)
      }
      return items
    }

    const setOrder = (el: HTMLElement, next: string) => {
      if (el.style.order !== next) el.style.order = next
    }

    const syncOrder = () => {
      const items = collectItems()
      const slot = resetSlotRef.current
      if (!isDesktop || !showResetSlot || !slot || bar.clientWidth <= 0) {
        for (const el of items) setOrder(el, "")
        if (slot) setOrder(slot, "")
        return
      }
      const gap = parseFloat(window.getComputedStyle(bar).columnGap) || 8
      const resetWidth = slot.offsetWidth || 80
      const budget = bar.clientWidth - resetWidth - gap
      const visible: { el: HTMLElement; width: number }[] = []
      for (const el of items) {
        const w = el.offsetWidth
        if (w > 0) visible.push({ el, width: w })
      }
      let used = 0
      let row1Count = 0
      for (const entry of visible) {
        const next = row1Count === 0 ? entry.width : used + gap + entry.width
        if (next <= budget + 0.5) {
          used = next
          row1Count += 1
        } else {
          break
        }
      }
      if (row1Count === 0 || row1Count >= visible.length) {
        for (const el of items) setOrder(el, "")
        setOrder(slot, "")
        return
      }
      const visibleSet = new Set(visible.map((v) => v.el))
      for (const el of items) {
        if (!visibleSet.has(el)) setOrder(el, "")
      }
      for (let i = 0; i < visible.length; i++) {
        setOrder(visible[i].el, i < row1Count ? "0" : "2")
      }
      setOrder(slot, "1")
    }

    syncOrder()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(syncOrder)
    observer.observe(bar)
    for (const el of collectItems()) observer.observe(el)
    return () => observer.disconnect()
  }, [isDesktop, drawerMounted, showResetSlot, children, search])

  const handleReset = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!onClear) return
    const bar = e.currentTarget.closest("[data-slot=filter-bar]")
    setResetSeq((s) => s + 1)
    onClear()
    // Reset goes away with the last filter. Focus moves to the bar itself
    // (no ring, nothing looks active), so Tab carries on from the filters
    // and the search box is not opened for typing.
    setTimeout(() => {
      ;(bar as HTMLElement | null)?.focus()
    }, 0)
  }

  const handleDrawerReset = (e: React.MouseEvent<HTMLButtonElement>) => {
    const sheet = e.currentTarget.closest("[data-slot=drawer-popup]")
    if (onClearFields) {
      onClearFields()
    } else if (search) {
      let cleared = false
      for (const child of fields) {
        if (clearFieldChild(child)) cleared = true
      }
      if (!cleared) onClear?.()
    } else {
      onClear?.()
    }
    setTimeout(() => {
      sheet?.querySelector<HTMLElement>("[data-slot=drawer-title]")?.focus()
    }, 0)
  }

  return (
    <div
      ref={barRef}
      data-slot="filter-bar"
      tabIndex={-1}
      className={cn(
        "relative flex w-full min-w-0 flex-wrap items-center gap-2 outline-none",
        className
      )}
    >
      {search ? (
        <div
          data-slot="filter-search"
          className="w-[312px] max-w-full min-w-0 max-sm:w-auto max-sm:flex-1 [&_[data-slot=search-input]]:w-full [@media(max-height:500px)_and_(pointer:coarse)]:w-auto [@media(max-height:500px)_and_(pointer:coarse)]:flex-1"
        >
          <FilterResetContext value={resetSeq}>{search}</FilterResetContext>
        </div>
      ) : null}
      {fields.length ? (
        // Below sm (and on a short touch screen): every field in a bottom sheet.
        <Button
          ref={sheetTriggerRef}
          type="button"
          variant={fieldsActive > 0 ? "set" : "outline"}
          data-slot="filter-sheet-trigger"
          data-active={fieldsActive > 0 ? "true" : undefined}
          aria-label={
            fieldsActive > 0 ? `Filters, ${fieldsActive} set` : "Filters"
          }
          onFocus={() => {
            sheetTriggerFocusedRef.current = true
          }}
          onBlur={() => {
            sheetTriggerFocusedRef.current = false
          }}
          onClick={() => {
            setDrawerMounted(true)
            setOpen(true)
          }}
          className={cn(
            "relative shrink-0 pointer-coarse:h-10 sm:[@media_not_all_and_(max-height:500px)_and_(pointer:coarse)]:hidden",

          )}
        >
          <ListFilterIcon data-icon="inline-start" aria-hidden />
          Filters
          <CountBadge count={fieldsActive} />
        </Button>
      ) : null}
      {/* From sm up: every pill, wrapping onto as many rows as it takes. */}
      {isDesktop && !drawerMounted ? (
        <div
          data-slot="filter-pills"
          onFocus={() => {
            desktopFilterFocusedRef.current = true
          }}
          onBlur={() => {
            desktopFilterFocusedRef.current = false
          }}
          className="contents max-sm:hidden [@media(max-height:500px)_and_(pointer:coarse)]:hidden"
        >
          {children}
        </div>
      ) : null}
      {showResetSlot ? (
        <div
          ref={resetSlotRef}
          data-slot="filter-reset-slot"
          className="ml-auto flex h-8 min-w-20 shrink-0 items-center justify-end max-sm:hidden pointer-coarse:h-10 [@media(max-height:500px)_and_(pointer:coarse)]:hidden"
        >
          {resetRendered ? (
            // The pills' own frame, icon and label, so it reads as one of the row.
            <button
              ref={resetRef}
              type="button"
              onFocus={() => {
                desktopFilterFocusedRef.current = true
              }}
              onBlur={() => {
                desktopFilterFocusedRef.current = false
              }}
              onClick={handleReset}
              data-slot="filter-reset"
              data-state={showReset ? "open" : "closed"}
              aria-label="Reset filters"
              aria-hidden={!showReset || undefined}
              inert={!showReset || undefined}
              className={cn(
                PILL,
                "group min-w-20 cursor-pointer justify-center gap-1.5 border-dashed border-input bg-transparent px-2.5 text-muted-foreground outline-none hover:border-solid hover:bg-hover hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo",
                showReset
                  ? animateResetIn &&
                      "animate-in fade-in-0 zoom-in-95 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  : "pointer-events-none animate-out fade-out-0 zoom-out-95 fill-mode-forwards duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
              )}
            >
              <RotateCcwIcon
                className="size-3.5 shrink-0 text-muted-foreground transition-[color,rotate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:-rotate-45 group-hover:text-foreground"
                aria-hidden
              />
              Reset
            </button>
          ) : null}
        </div>
      ) : null}

      {fields.length ? (
        <Drawer
          open={open}
          onOpenChange={(next) => {
            if (next) setDrawerMounted(true)
            setOpen(next)
          }}
          onOpenChangeComplete={(next) => {
            if (!next) {
              setDrawerMounted(false)
              if (focusBarOnDrawerCloseRef.current) {
                focusBarOnDrawerCloseRef.current = false
                const restore = () => {
                  const active = document.activeElement
                  if (
                    !active ||
                    active === document.body ||
                    active === document.documentElement ||
                    (isDesktopRef.current &&
                      active === sheetTriggerRef.current) ||
                    Boolean(active.closest('[data-slot="drawer-popup"]'))
                  ) {
                    const target = isDesktopRef.current
                      ? barRef.current
                      : (sheetTriggerRef.current ?? barRef.current)
                    target?.focus({ preventScroll: true })
                  }
                }
                restore()
                queueMicrotask(restore)
              }
            }
          }}
          showSwipeHandle
        >
          <DrawerContent
            initialFocus={title}
            finalFocus={() => (isDesktopRef.current ? false : true)}
          >
            <DrawerHeader>
              <DrawerTitle ref={title} tabIndex={-1} className="outline-none">
                Filters
              </DrawerTitle>
              <DrawerDescription>
                Changes apply as you make them.
              </DrawerDescription>
            </DrawerHeader>
            <DrawerBody className="grid content-start gap-3">
              <FilterSheetContext value={true}>{children}</FilterSheetContext>
            </DrawerBody>
            <DrawerFooter className="flex-row [&_[data-slot=button]]:h-10">
              {(fieldsActive > 0 || drawerResettable) &&
              (onClearFields || onClear) ? (
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1"
                  onClick={handleDrawerReset}
                >
                  <RotateCcwIcon data-icon="inline-start" aria-hidden />
                  Reset
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => setOpen(false)}
              >
                Done
              </Button>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      ) : null}
    </div>
  )
}

/**
 * A FilterBar and what it filters, when that is not a table (cards, a tree,
 * tabs): the same 8px a table keeps under its `filters`, whatever the
 * filters leave below (a "no match" included).
 *
 * <Filtered by={<FilterBar ... />}>
 * {rows.length ? <CardGrid>...</CardGrid> : <NoMatches what="groups" />}
 * </Filtered>
 */
export function Filtered({
  by,
  children,
  className,
}: {
  /** The FilterBar. */
  by: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const items = flattenFields(children)
  return (
    <div
      data-slot="filtered"
      className={cn("grid min-w-0 grid-cols-1 gap-2", className)}
    >
      {by}
      {items.length > 1 ? (
        <div className="grid min-w-0 grid-cols-1 gap-(--card-gap)">
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  )
}

/**
 * One filter, as a pill. Wrap the control (`MultiSelect`, `SelectField`,
 * `DateRangeField`, `DateField`): inside a FilterField it drops its own frame
 * and shows `label` while unset, so there is no label above and no
 * placeholder to write.
 *
 * - The pill is content-sized (`min-w-[104px]` on desktop, `w-full` in the
 * mobile filter sheet) and grows to fit its label or active value.
 * (`className` can cap it, e.g. `max-w-48`: a longer value then ends in
 * an ellipsis.)
 * - `active`: the filter is set. The pill fills in and shows the value in
 * place of the label; give the control an `icon` so the pill still says
 * which filter it is.
 * - `onClear`: adds the pill's × while set, where the chevron was. Omit it
 * for a choice that is never empty.
 *
 * The label has id `${id}-label`: give the control `id={id}` and
 * `labelledBy={`${id}-label`}`.
 *
 * <FilterField id="state" label="State" active={states.length > 0} onClear={() => setStates([])}>
 * <MultiSelect id="state" labelledBy="state-label" icon={<CircleDotIcon />}
 * options={...} value={states} onChange={setStates} />
 * </FilterField>
 */
export function FilterField({
  id,
  label,
  active = false,
  onClear,
  children,
  className,
}: {
  id: string
  label: string
  active?: boolean
  onClear?: () => void
  children: React.ReactNode
  /** On the pill (`max-w-48` caps a long one). */
  className?: string
}) {
  const inSheet = useContext(FilterSheetContext)
  const fieldRef = useRef<HTMLDivElement>(null)
  const clearable = Boolean(onClear)
  const showClear = Boolean(active && onClear)
  const [animateClearIn, setAnimateClearIn] = useState(false)
  const [prevShowClear, setPrevShowClear] = useState(showClear)
  if (showClear !== prevShowClear) {
    setPrevShowClear(showClear)
    setAnimateClearIn(showClear)
  }
  const state = useMemo(
    () => ({ label, active, clearable, onClear, anchorRef: fieldRef }),
    [label, active, clearable, onClear]
  )
  return (
    <div
      ref={fieldRef}
      data-slot="filter-field"
      data-active={active ? "true" : undefined}
      className={cn(
        PILL,
        "inline-grid grid-cols-[minmax(0,1fr)_auto] [&>:not([data-slot=filter-clear])]:col-start-1 [&>:not([data-slot=filter-clear])]:row-start-1",
        active ? PILL_ON : PILL_OFF,
        PILL_DISABLED,
        PILL_FOCUS,
        !inSheet && "min-w-[104px]",
        className,
        inSheet && "h-10 w-full max-w-none"
      )}
    >
      <label id={`${id}-label`} htmlFor={id} className="sr-only">
        {label}
      </label>
      <FilterFieldContext value={state}>{children}</FilterFieldContext>
      <span
        aria-hidden
        className="pointer-events-none invisible h-0 min-w-0 truncate px-5 text-sm font-medium select-none"
      >
        {label}
      </span>
      {showClear ? (
        <ClearButton
          surface="pill"
          data-slot="filter-clear"
          aria-label={`Clear ${label} filter`}
          onClick={() => {
            onClear?.()
            // The × goes away with the value: focus stays on the pill.
            window.setTimeout(() => document.getElementById(id)?.focus(), 0)
          }}
          // Equal inset from top, bottom and right inside the 1px-bordered pill:
          // h-8 (30px inner) -> size-6 (24px) with 3px all round;
          // h-10 (38px inner, sheet or coarse pointer) -> size-7 (28px) with 5px all round.
          className={cn(
            "col-start-2 row-start-1",
            animateClearIn &&
              "animate-in fade-in-0 zoom-in-95 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            inSheet
              ? "mr-[5px] size-7"
              : "mr-[3px] pointer-coarse:mr-[5px] pointer-coarse:size-7"
          )}
        />
      ) : null}
    </div>
  )
}

/**
 * A yes/no filter ("Needs attention") as a checkbox pill: the box says it is
 * a thing you tick, and ticking it fills the pill like any set filter. Its
 * width never changes. The same frame as a FilterField, so a row of filters
 * reads as one set.
 */
export function FilterToggle({
  id,
  children,
  checked,
  onCheckedChange,
  className,
}: {
  id?: string
  /** The pill's text ("Has errors"). */
  children: React.ReactNode
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
}) {
  const inSheet = useContext(FilterSheetContext)
  const auto = useId()
  const boxId = id ?? `${auto}-toggle`
  const labelId = `${boxId}-label`
  return (
    <label
      id={labelId}
      data-slot="filter-toggle"
      data-active={checked ? "true" : undefined}
      className={cn(
        PILL,
        checked ? PILL_ON : PILL_OFF,
        PILL_DISABLED,
        PILL_FOCUS,
        "cursor-pointer gap-2 px-2.5 select-none",
        className,
        inSheet && "h-10 w-full"
      )}
    >
      <Checkbox
        id={boxId}
        aria-labelledby={labelId}
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        // The pill carries the focus ring.
        className="focus-visible:border-box-line focus-visible:ring-0 focus-visible:outline-none data-checked:focus-visible:border-transparent data-checked:focus-visible:outline-none data-indeterminate:focus-visible:border-transparent data-indeterminate:focus-visible:outline-none"
      />
      <span className="inline-grid min-w-0">
        <span className="col-start-1 row-start-1 truncate">{children}</span>
        <span
          aria-hidden
          className="invisible col-start-1 row-start-1 truncate font-medium select-none"
        >
          {children}
        </span>
      </span>
    </label>
  )
}
