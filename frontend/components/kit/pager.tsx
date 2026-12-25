"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { formBarPadding } from "@/components/kit/form-bar"
import { keepPlace } from "@/components/kit/nav-trail"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { ashyMeta } from "@/lib/ashy-meta"
import { num } from "@/lib/format"
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
} from "@/lib/page-size-prefs"
import { plainDigits } from "@/lib/read-number"
import { cn } from "@/lib/utils"

export {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
}

type PagerAnchor = {
  anchorTop: number
  scrollParent: HTMLElement
  capturedScrollTop: number
  expiresAt: number
  cleanup?: () => void
}

const pendingFooterAnchors = new WeakMap<HTMLElement, PagerAnchor>()

function scrolledExternally(
  scrollParent: HTMLElement,
  referenceScrollTop: number
) {
  const current = scrollParent.scrollTop
  if (Math.abs(current - referenceScrollTop) <= 1) return false
  const maxScroll = Math.max(
    0,
    scrollParent.scrollHeight - scrollParent.clientHeight
  )
  // Shrinking the table can clamp scrollTop down to the new bottom without
  // user intent; any scroll away from the bottom is an external scroll.
  return current < maxScroll - 2
}

function clearPendingFooterAnchor(host: HTMLElement) {
  const existing = pendingFooterAnchors.get(host)
  if (!existing) return
  existing.cleanup?.()
  pendingFooterAnchors.delete(host)
}

function findScrollParent(el: HTMLElement): HTMLElement | null {
  if (typeof window === "undefined") return null
  let cur: HTMLElement | null = el.parentElement
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const oy = window.getComputedStyle(cur).overflowY
    if (oy === "auto" || oy === "scroll" || oy === "overlay") return cur
    cur = cur.parentElement
  }
  return (
    (document.scrollingElement as HTMLElement | null) ??
    document.documentElement
  )
}

function footerAnchorHost(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null
  return el.closest<HTMLElement>('[data-slot="table-foot"]') ?? el
}

/**
 * Snapshot the bottom controls row's viewport position before a page/pageSize
 * change so `Pager` can compensate `scrollTop` synchronously after the new
 * rows render, keeping the paginator stationary under the pointer wherever the
 * scroll range allows.
 */
function capturePagerAnchor(
  el: HTMLElement | null,
  options?: { skipAtTop?: boolean }
) {
  const host = footerAnchorHost(el)
  if (!host) return
  const scrollParent = findScrollParent(host)
  if (!scrollParent) return
  if (options?.skipAtTop && scrollParent.scrollTop <= 1) return
  const rect = host.getBoundingClientRect()
  if (rect.height === 0) return
  const isDoc =
    scrollParent === document.documentElement || scrollParent === document.body
  const vpTop = isDoc ? 0 : scrollParent.getBoundingClientRect().top
  const vpBottom = isDoc
    ? window.innerHeight
    : scrollParent.getBoundingClientRect().bottom
  if (rect.bottom <= vpTop || rect.top >= vpBottom) return
  clearPendingFooterAnchor(host)
  const capturedScrollTop = scrollParent.scrollTop
  const anchor: PagerAnchor = {
    anchorTop: rect.top,
    scrollParent,
    capturedScrollTop,
    expiresAt: Date.now() + 3000,
  }
  const cancelIfCurrent = () => {
    if (pendingFooterAnchors.get(host) === anchor) {
      clearPendingFooterAnchor(host)
    }
  }
  const onScroll = () => {
    if (scrolledExternally(scrollParent, capturedScrollTop)) {
      cancelIfCurrent()
    }
  }
  const scrollTarget: EventTarget =
    isDoc && typeof window !== "undefined" ? window : scrollParent
  scrollTarget.addEventListener("scroll", onScroll, { passive: true })
  scrollParent.addEventListener("wheel", cancelIfCurrent, { passive: true })
  scrollParent.addEventListener("touchstart", cancelIfCurrent, {
    passive: true,
  })
  anchor.cleanup = () => {
    scrollTarget.removeEventListener("scroll", onScroll)
    scrollParent.removeEventListener("wheel", cancelIfCurrent)
    scrollParent.removeEventListener("touchstart", cancelIfCurrent)
  }
  pendingFooterAnchors.set(host, anchor)
}

/**
 * The table's pagination, centered in the bottom controls row (`TableFooter`):
 * Previous arrow, clickable jump-to-page range, Next arrow — `‹ 1–20 of 48 ›`.
 *
 * - The range is the count: a paged table needs no separate "142 items".
 * - `steady` (a filtered list): the arrows and the range stay even when the
 * result fits on one page or is empty (the arrows are then disabled), so
 * the row looks the same whatever the filters leave. Without it, one page
 * shows `summary` ("8 items") and no arrows, or nothing; on desktop a
 * footer with nothing else in it then takes no room at all.
 * - When `onPageChange` (plus `page` & `totalPages`, or derivable from `total`
 * and `pageSize`) is passed, the range is a button that opens a compact
 * "Go to page" popover so operators can jump directly to any page.
 * - Every press counts while an answer is awaited: `page`, `hasPrev` and
 *   `hasNext` are of the page asked for, `offset` and `count` of the rows on
 *   screen. Only the repeats of a held key wait for the answer (`loading`).
 * - The arrows use `aria-disabled` at the ends (never `disabled`) so keyboard
 * focus never drops to `<body>` when reaching the first or last page.
 */
export function Pager({
  total,
  offset,
  count,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  page,
  pageSize,
  totalPages: totalPagesProp,
  onPageChange,
  prevLabel = "Previous",
  nextLabel = "Next",
  summary,
  steady = false,
  loading = false,
  compact: _compact,
  label = "Pages",
  className,
}: {
  total: number
  /** Rows before this page. */
  offset: number
  /** Rows on this page. */
  count: number
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  /** 1-based page asked for (enables jump-to-page popover when paired with `onPageChange`). */
  page?: number
  /** Rows per page (used to derive `totalPages` / `page` when omitted). */
  pageSize?: number
  /** Total number of pages (derived from `total` and `pageSize` if omitted). */
  totalPages?: number
  /** Called with a 1-based page number when the user jumps via the popover. */
  onPageChange?: (page: number) => void
  prevLabel?: string
  nextLabel?: string
  /** Shown in place of the pager when there is one page ("8 items"). */
  summary?: React.ReactNode
  /** Keep the range and the (disabled) arrows on one page too. */
  steady?: boolean
  /** True while the table's next page is still loading (defers footer scroll compensation, and holds back a held key). */
  loading?: boolean
  /** @deprecated The pager has one style. */
  compact?: boolean
  /** The nav's accessible name. */
  label?: string
  className?: string
}) {
  void _compact
  const inputId = useId()
  const [jumpOpen, setJumpOpen] = useState(false)
  const [draftPage, setDraftPage] = useState("")
  const [jumpCollisionPadding, setJumpCollisionPadding] = useState({
    top: 8,
    right: 8,
    bottom: 8,
    left: 8,
  })
  const navRef = useRef<HTMLElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const navStateRef = useRef({ hasPrev, hasNext, onPrev, onNext, loading })
  useEffect(() => {
    navStateRef.current = { hasPrev, hasNext, onPrev, onNext, loading }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return

      const nav = navRef.current
      if (!nav || !nav.isConnected) return
      const isVisible = (el: HTMLElement) => {
        if (el.closest("[hidden], [aria-hidden='true']")) return false
        const style = window.getComputedStyle(el)
        return style.display !== "none" && style.visibility !== "hidden"
      }
      if (!isVisible(nav)) return

      const target = event.target instanceof HTMLElement ? event.target : null
      if (target) {
        // The page's arrows are a fallback: they act only when nothing
        // focused uses arrows itself (text fields, and every composite
        // widget, toolbars included: QueryFilters moves between its chips).
        const blockedEditableOrWidget = target.closest(
          "input, textarea, select, [contenteditable='true'], [aria-activedescendant], [role='textbox'], [role='searchbox'], [role='spinbutton'], [role='combobox'][aria-expanded='true'], [role='slider'], [role='scrollbar'], [role='radiogroup'], [role='radio'], [role='tablist'], [role='tab'], [role='toolbar'], [role='menu'], [role='menubar'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='listbox'], [role='option'], [role='grid'], [role='treegrid'], [role='tree'], [role='treeitem'], [data-slot='table-container'][tabindex='0'], [data-slot='virtual-table-scroll'], [data-slot='virtual-table-mobile-scroll']"
        )
        if (target.isContentEditable || blockedEditableOrWidget) return
        const popupAncestor = target.closest(
          "[role='menu'], [role='listbox'], [role='dialog'], [role='alertdialog'], [data-slot='popover-content'], [data-slot='select-content'], [data-slot='combobox-content'], [data-slot='dropdown-menu-content'], [data-slot='unified-calendar']"
        )
        if (
          popupAncestor &&
          !popupAncestor.closest(
            "[data-closed], [hidden], [aria-hidden='true']"
          )
        ) {
          return
        }
      }

      const hasOpenOverlay = Array.from(
        document.querySelectorAll<HTMLElement>(
          "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [data-slot='popover-content'][data-open], [data-slot='select-content'][data-open], [data-slot='combobox-content'][data-open], [data-slot='dropdown-menu-content'][data-open]"
        )
      ).some(
        (el) =>
          !el.closest("[data-closed], [hidden], [aria-hidden='true']") &&
          isVisible(el)
      )
      if (hasOpenOverlay) {
        return
      }

      // If multiple visible pagers share a page (e.g. docs/matrix), only switch
      // the pager whose table currently owns focus.
      const visiblePagers = Array.from(
        document.querySelectorAll<HTMLElement>("[data-pager='bottom']")
      ).filter(isVisible)
      if (visiblePagers.length > 1) {
        const tableRoot = nav.closest(
          "[data-slot='list-table'], [data-slot='data-table'], [data-slot='card-list']"
        )
        const active = document.activeElement
        if (
          !tableRoot ||
          !(active instanceof Node) ||
          !tableRoot.contains(active)
        ) {
          return
        }
      }

      const state = navStateRef.current
      // A held key must not race through the pages.
      if (event.repeat && state.loading) {
        event.preventDefault()
        return
      }
      if (event.key === "ArrowLeft" && state.hasPrev) {
        event.preventDefault()
        capturePagerAnchor(nav, { skipAtTop: true })
        state.onPrev()
      } else if (event.key === "ArrowRight" && state.hasNext) {
        event.preventDefault()
        capturePagerAnchor(nav, { skipAtTop: true })
        state.onNext()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const sliceKey = `${offset}:${count}:${total}:${pageSize ?? ""}`
  const prevSliceRef = useRef(sliceKey)
  const prevLoadingRef = useRef(Boolean(loading))
  useIsomorphicLayoutEffect(() => {
    const sliceChanged = prevSliceRef.current !== sliceKey
    const loadingCleared = prevLoadingRef.current && !loading
    prevSliceRef.current = sliceKey
    prevLoadingRef.current = Boolean(loading)

    if (!sliceChanged && !loadingCleared) return

    const host = footerAnchorHost(navRef.current)
    if (!host) return
    const anchor = pendingFooterAnchors.get(host)
    if (!anchor) return
    if (Date.now() > anchor.expiresAt || !anchor.scrollParent.isConnected) {
      clearPendingFooterAnchor(host)
      return
    }

    const tableRoot = host.closest<HTMLElement>(
      '[data-slot="list-table"], [data-slot="data-table"], [data-slot="card-list"]'
    )

    let cleanupSettle: (() => void) | undefined

    const runCompensate = (withRows: boolean) => {
      const currentAnchor = pendingFooterAnchors.get(host)
      if (!currentAnchor) return
      clearPendingFooterAnchor(host)
      if (
        Date.now() > currentAnchor.expiresAt ||
        !currentAnchor.scrollParent.isConnected ||
        // Not while the rows are being swapped: the list is short for a
        // moment then, and Safari cuts the scroll to that.
        (!withRows &&
          scrolledExternally(
            currentAnchor.scrollParent,
            currentAnchor.capturedScrollTop
          ))
      ) {
        return
      }

      // Where this code last left the scroller. If it is anywhere else,
      // something other than us scrolled (the user, a script, a #hash jump):
      // the page is theirs now, and pulling it back would undo them.
      let leftAt = currentAnchor.scrollParent.scrollTop
      const compensate = () => {
        if (!host.isConnected || !currentAnchor.scrollParent.isConnected) return
        const delta = host.getBoundingClientRect().top - currentAnchor.anchorTop
        if (Math.abs(delta) >= 1) {
          currentAnchor.scrollParent.scrollTop += delta
        }
        leftAt = currentAnchor.scrollParent.scrollTop
        if (currentAnchor.scrollParent.id === "main") keepPlace(leftAt)
      }

      // Immediate synchronous compensation on commit (zero-frame jump even when
      // the new page holds the same row count with taller/shorter wrapped rows).
      compensate()

      // Keep compensating briefly if child layout effects / ResizeObservers
      // (e.g. OverflowList folding or late row-height settling) shift the table
      // above the footer on the next frame. Any user scroll/pointer/key input
      // cancels observation immediately, and so does any scroll we did not
      // make ourselves (`leftAt`).
      if (typeof ResizeObserver === "undefined") return
      const surface =
        tableRoot?.querySelector<HTMLElement>(".surface") ??
        (host.previousElementSibling instanceof HTMLElement
          ? host.previousElementSibling
          : null)
      if (!surface) return

      let active = true
      const observer = new ResizeObserver(() => {
        if (!active) return
        if (Math.abs(currentAnchor.scrollParent.scrollTop - leftAt) > 1) {
          stop()
          return
        }
        compensate()
      })
      observer.observe(surface)

      const stop = () => {
        if (!active) return
        active = false
        observer.disconnect()
        window.clearTimeout(timer)
        currentAnchor.scrollParent.removeEventListener("wheel", stop)
        currentAnchor.scrollParent.removeEventListener("touchstart", stop)
        window.removeEventListener("pointerdown", stop)
        window.removeEventListener("keydown", stop)
      }

      const timer = window.setTimeout(stop, 250)
      currentAnchor.scrollParent.addEventListener("wheel", stop, {
        passive: true,
      })
      currentAnchor.scrollParent.addEventListener("touchstart", stop, {
        passive: true,
      })
      window.addEventListener("pointerdown", stop, { passive: true })
      window.addEventListener("keydown", stop, { passive: true })

      cleanupSettle = stop
    }

    // While the table is still loading new rows, keep the anchor intact until
    // `loading` flips false (or the surrounding table's `aria-busy` clears).
    if (loading) return

    const busyTable = tableRoot?.querySelector<HTMLElement>(
      // A quiet poll changes no page: nothing to wait for.
      'table[aria-busy="true"]:not([data-polling])'
    )
    if (busyTable) {
      if (typeof MutationObserver === "undefined") return
      const mutationObserver = new MutationObserver(() => {
        if (
          !busyTable.isConnected ||
          busyTable.getAttribute("aria-busy") !== "true"
        ) {
          mutationObserver.disconnect()
          runCompensate(false)
        }
      })
      mutationObserver.observe(busyTable, {
        attributes: true,
        attributeFilter: ["aria-busy"],
      })
      return () => {
        mutationObserver.disconnect()
        cleanupSettle?.()
      }
    }

    runCompensate(sliceChanged)
    return () => {
      cleanupSettle?.()
    }
  }, [sliceKey, loading])

  // Derive totalPages and current page without ever dividing by a short final
  // page's `count` when `pageSize` and `totalPages` are omitted (e.g. cursor paging).
  const safePageProp =
    page !== undefined && Number.isFinite(page) && page >= 1
      ? Math.trunc(page)
      : undefined
  const safePageSize =
    pageSize !== undefined && Number.isFinite(pageSize) && pageSize > 0
      ? Math.trunc(pageSize)
      : undefined
  const safeTotalPagesProp =
    totalPagesProp !== undefined &&
    Number.isFinite(totalPagesProp) &&
    totalPagesProp >= 1
      ? Math.trunc(totalPagesProp)
      : undefined

  const inferredPageSize =
    safePageSize ??
    (safePageProp !== undefined && safePageProp > 1 && offset > 0
      ? offset / (safePageProp - 1)
      : hasNext && count > 0
        ? count
        : undefined)

  const knownTotalPages: number | null =
    safeTotalPagesProp !== undefined
      ? safeTotalPagesProp
      : safePageSize !== undefined
        ? Math.max(1, Math.ceil(total / safePageSize))
        : !hasNext
          ? offset === 0
            ? 1
            : safePageProp !== undefined
              ? safePageProp
              : null
          : inferredPageSize !== undefined && inferredPageSize > 0
            ? Math.max(2, Math.ceil(total / inferredPageSize))
            : null

  const knownPage: number | null =
    safePageProp !== undefined
      ? safePageProp
      : safePageSize !== undefined
        ? Math.floor(offset / safePageSize) + 1
        : offset === 0
          ? 1
          : hasNext && count > 0
            ? Math.floor(offset / count) + 1
            : knownTotalPages

  const resolvedTotalPages = knownTotalPages ?? 1
  const resolvedPage = knownPage ?? 1
  // Behind `page` while the page asked for is on its way.
  const shownPage =
    safePageSize !== undefined
      ? Math.floor(offset / safePageSize) + 1
      : resolvedPage

  const canJump = Boolean(
    onPageChange &&
    knownTotalPages !== null &&
    knownTotalPages > 1 &&
    knownPage !== null
  )

  if (!hasPrev && !hasNext && !steady)
    return summary && total > 0 ? (
      <span
        ref={navRef}
        data-slot="table-summary"
        className="pl-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
      >
        {summary}
      </span>
    ) : pageSize !== undefined ? (
      <span ref={navRef} hidden aria-hidden="true" />
    ) : null

  const from = count === 0 ? 0 : offset + 1
  const to = Math.min(total, offset + count)
  const range =
    total === 0 || count === 0
      ? `0 of ${num(total)}`
      : `${num(from)}–${num(to)} of ${num(total)}`
  const maxRange =
    total === 0 ? "0 of 0" : `${num(total)}–${num(total)} of ${num(total)}`
  const rangeLabel = (
    <span aria-hidden className="inline-grid place-items-center">
      {maxRange !== range ? (
        <span className="invisible col-start-1 row-start-1 h-0 overflow-hidden whitespace-nowrap tabular-nums select-none @max-[420px]/foot:hidden">
          {maxRange}
        </span>
      ) : null}
      <span className="col-start-1 row-start-1 whitespace-nowrap tabular-nums">
        {range}
      </span>
    </span>
  )

  const submitJump = (event: React.FormEvent) => {
    event.preventDefault()
    if (!onPageChange) return
    const parsed = Number.parseInt(draftPage.trim(), 10)
    if (!Number.isFinite(parsed)) return
    const clamped = Math.min(resolvedTotalPages, Math.max(1, parsed))
    setJumpOpen(false)
    if (clamped !== resolvedPage || clamped !== shownPage) {
      capturePagerAnchor(navRef.current)
      onPageChange(clamped)
    }
  }

  return (
    <nav
      ref={navRef}
      aria-label={label}
      data-pager="bottom"
      data-slot="pager"
      onKeyDown={(event) => {
        // Enter held on an arrow presses it again and again.
        if (event.key === "Enter" && event.repeat && loading)
          event.preventDefault()
      }}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1 text-sm text-muted-foreground pointer-coarse:h-10",
        className
      )}
    >
      <Button
        type="button"
        variant="outline"
        size="icon"
        data-pager-prev=""
        aria-label={prevLabel}
        aria-disabled={!hasPrev || undefined}
        onClick={() => {
          if (hasPrev) {
            capturePagerAnchor(navRef.current)
            onPrev()
          }
        }}
        className="border-input text-muted-foreground"
      >
        <ChevronLeftIcon className="size-4" aria-hidden />
      </Button>
      {canJump ? (
        <Popover
          open={jumpOpen}
          onOpenChange={(next) => {
            if (next) {
              setDraftPage(String(resolvedPage))
              const pad = formBarPadding()
              setJumpCollisionPadding((prev) =>
                prev.bottom === pad.bottom ? prev : pad
              )
            }
            setJumpOpen(next)
          }}
        >
          <PopoverTrigger
            render={
              <button
                type="button"
                data-pager-jump=""
                aria-label={`${range}, page ${num(shownPage)} of ${num(resolvedTotalPages)}. Jump to page`}
                className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-2 text-sm whitespace-nowrap text-muted-foreground tabular-nums transition-[color,background-color,box-shadow] duration-150 outline-none hover:bg-hover hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo aria-expanded:bg-hover aria-expanded:text-foreground @max-[420px]/foot:px-1.5 pointer-coarse:h-10"
              />
            }
          >
            {rangeLabel}
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="center"
            sideOffset={6}
            collisionPadding={jumpCollisionPadding}
            initialFocus={inputRef}
            className="w-52 gap-2 text-sm"
          >
            <form
              data-slot="pager-jump-popover"
              onSubmit={submitJump}
              className="grid gap-2"
            >
              <div className="flex items-center justify-between gap-2 text-sm">
                <label
                  htmlFor={inputId}
                  className="font-medium text-foreground"
                >
                  Go to page
                </label>
                <span className="text-xs text-muted-foreground tabular-nums">
                  1–{num(resolvedTotalPages)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  ref={inputRef}
                  id={inputId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  value={draftPage}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => {
                    const digits = plainDigits(
                      event.target.value,
                      ashyMeta.numbers.locale
                    ).replace(/\D/g, "")
                    setDraftPage(digits)
                  }}
                  className="h-8 min-w-0 flex-1 px-2.5 text-sm tabular-nums max-sm:h-10 max-sm:text-base pointer-coarse:h-10 pointer-coarse:text-base"
                />
                <Button
                  type="submit"
                  variant="default"
                  className="shrink-0 px-3 max-sm:h-10"
                  disabled={!draftPage.trim()}
                >
                  Go
                </Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
      ) : (
        <span className="inline-flex h-8 items-center justify-center px-2 whitespace-nowrap tabular-nums select-none @max-[420px]/foot:px-1.5 pointer-coarse:h-10">
          {rangeLabel}
        </span>
      )}
      <span className="sr-only" aria-live="polite">
        {range}
      </span>
      <Button
        type="button"
        variant="outline"
        size="icon"
        data-pager-next=""
        aria-label={nextLabel}
        aria-disabled={!hasNext || undefined}
        onClick={() => {
          if (hasNext) {
            capturePagerAnchor(navRef.current)
            onNext()
          }
        }}
        className="border-input text-muted-foreground"
      >
        <ChevronRightIcon className="size-4" aria-hidden />
      </Button>
    </nav>
  )
}

/**
 * Compact rows-per-page selector for the right side of `TableFooter`:
 * pill trigger (`20 / page ▾`) matching the footer's `h-8` / `text-sm` chrome
 * and opening upward (`side="top"`, `align="end"`) with standard dropdown rows.
 */
export function PageSizeSelect({
  value,
  onChange,
  options = DEFAULT_PAGE_SIZE_OPTIONS,
  label = "Rows per page",
  className,
}: {
  value: number
  onChange: (pageSize: number) => void
  options?: readonly number[]
  label?: string
  className?: string
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [collisionPadding, setCollisionPadding] = useState({
    top: 8,
    right: 8,
    bottom: 8,
    left: 8,
  })
  const sizes = useMemo(() => {
    const set = new Set<number>(options)
    if (Number.isFinite(value) && value > 0) set.add(value)
    return [...set].sort((a, b) => a - b)
  }, [options, value])

  return (
    <Select
      value={String(value)}
      onOpenChange={(next) => {
        if (!next) return
        const pad = formBarPadding()
        setCollisionPadding((prev) => (prev.bottom === pad.bottom ? prev : pad))
      }}
      onValueChange={(next) => {
        if (!next) return
        const parsed = Number.parseInt(next, 10)
        if (Number.isFinite(parsed) && parsed > 0 && parsed !== value) {
          capturePagerAnchor(triggerRef.current)
          onChange(parsed)
        }
      }}
    >
      <SelectTrigger
        ref={triggerRef}
        aria-label={label}
        data-slot="page-size-select"
        className={cn(
          "gap-1.5 pr-2 pl-2.5 text-sm text-muted-foreground hover:text-foreground aria-expanded:text-foreground data-popup-open:text-foreground @max-[420px]/foot:gap-1 @max-[420px]/foot:pr-1.5 @max-[420px]/foot:pl-2 pointer-coarse:h-10!",
          className
        )}
      >
        <span className="tabular-nums">{num(value)} / page</span>
      </SelectTrigger>
      <SelectContent
        side="top"
        align="end"
        sideOffset={6}
        collisionPadding={collisionPadding}
        className="min-w-[7.75rem]"
      >
        {sizes.map((size) => (
          <SelectItem key={size} value={String(size)} className="tabular-nums">
            {num(size)} / page
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * @deprecated `Pager` automatically anchors the bottom controls row in the
 * viewport across page and page-size changes (including variable-height rows).
 * Do not call `afterPageChange` on page navigation — scrolling the table top
 * into view fights `Pager`'s stationary footer anchoring.
 */
export function afterPageChange(root: HTMLElement | null) {
  if (!root) return
  if (root.getBoundingClientRect().top < 0)
    root.scrollIntoView({ block: "start" })
}
