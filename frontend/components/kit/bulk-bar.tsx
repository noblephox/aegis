"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { ChevronDownIcon, XIcon } from "lucide-react"

import { titleWhenCut } from "@/components/kit/cut-text"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useMinimumBusy } from "@/hooks/use-pending-phase"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"
import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"
import { offPageCount } from "@/lib/selection"
import { cn } from "@/lib/utils"

const EXIT_MS = 150

/**
 * The selection chip is the button: Button's `label` variant (the label
 * wash at rest, one label step up when hovered or open). Its fills live in
 * the variant, never here: a className hover written on another variant
 * chain does not replace the variant's own and loses on CSS order (the
 * chip went darker on hover three times that way; e2e/hover-direction).
 */
const CHIP =
  "max-w-full min-w-0 shrink gap-1 pr-2 pl-2.5 font-medium tabular-nums max-sm:col-start-1 max-sm:row-start-1 max-sm:justify-self-start sm:min-w-[9.5rem] sm:justify-between"

/** Between the bar's groups: the same space on both sides. */
function Line({ hidden }: { hidden?: boolean }) {
  return (
    <span
      aria-hidden
      data-slot="bulk-line"
      className={cn(
        "mx-3 h-5 w-px shrink-0 bg-action-line max-md:hidden",
        hidden && "hidden"
      )}
    />
  )
}
const activeBulkBars = new Map<symbol, { height: number; inBand: boolean }>()

function syncBulkBarClearance() {
  if (typeof document === "undefined") return
  if (activeBulkBars.size === 0) {
    delete document.body.dataset.hasBulkBar
    delete document.body.dataset.bulkBarInBand
    document.body.style.removeProperty("--bulk-bar-height")
    return
  }
  document.body.dataset.hasBulkBar = "true"
  let maxHeight = 0
  let anyInBand = false
  for (const entry of activeBulkBars.values()) {
    if (entry.height > maxHeight) maxHeight = entry.height
    if (entry.inBand) anyInBand = true
  }
  if (anyInBand) {
    document.body.dataset.bulkBarInBand = "true"
  } else {
    delete document.body.dataset.bulkBarInBand
  }
  if (maxHeight > 0) {
    document.body.style.setProperty("--bulk-bar-height", `${maxHeight}px`)
  } else {
    document.body.style.removeProperty("--bulk-bar-height")
  }
}

/** Which bar a BulkButton sits in: it is a ghost button in the inline one. */
const BulkBarVariant = createContext<"sticky" | "inline" | "footer">("sticky")
/** True while Select Mode is open with zero rows selected yet. */
const BulkBarIdle = createContext(false)

/**
 * The bulk-action bar (docs/DESIGN_GUIDELINES.md §7 Tables).
 *
 * Floating (`footer`, `sticky`): one content-sized bar in three groups set
 * apart by lines. The selection chip ("3 rows selected") opens a menu:
 * Select this page, Select all N (when the table can name every row), Clear
 * selection. Then the actions, then `trailing` (Select Mode's `Done`).
 * Running an action does not end the selection: a second action needs no
 * re-selecting, and `Done` is what closes the bar.
 *
 * - `variant="footer"` (ListTable and DataTable draw it): floats over the
 *   bottom of the page area, centred on it (anchored to AppShell's
 *   `#shell-foot`). The table and the controls above it don't move when it
 *   appears; the page gains room to scroll its last rows clear of the bar.
 *   `active` (Select Mode is on) shows it before anything is ticked, with
 *   the actions waiting. Outside an AppShell, or in a docs example frame, it
 *   is `sticky`.
 * - `variant="sticky"` (default for standalone usage outside a table): sticks
 *   to the bottom of its scroller.
 * - `variant="inline"`: a tinted 32px row in the page flow ("N selected",
 *   the actions, Clear).
 * - Both floating bars lift toasts via `body[data-has-bulk-bar]`, keep an
 *   always-mounted live region (`role="status"`) so selections and resets
 *   are announced, and restore focus to `tableHome` when emptied.
 */
export function BulkBar({
  count,
  noun = { one: "row", other: "rows" },
  onClear,
  offPage = 0,
  busy = false,
  notice = "",
  variant = "sticky",
  active = false,
  page,
  all,
  trailing,
  children,
  className,
}: {
  count: number
  /** Selected rows not on the page shown (DataTable / ListTable pass it). */
  offPage?: number
  noun?: { one: string; other: string }
  onClear: () => void
  /** An action is running (`useBulkRunner().busy`): the bar is aria-busy. */
  busy?: boolean
  /** Said in the live region while nothing is selected (why it emptied). */
  notice?: string
  /** `"footer"`: floats over the shell's foot; `"sticky"` sticks to the bottom; `"inline"` sits in the flow. */
  variant?: "sticky" | "inline" | "footer"
  /** Select Mode is on: the bar shows with nothing selected yet. */
  active?: boolean
  /**
   * "Select this page (N)" in the chip's menu. `only`: the selection is
   * exactly this page already, so there is nothing left for it to do.
   */
  page?: { count: number; only: boolean; onSelect: () => void }
  /** "Select all N" in the chip's menu: every row the filter matches. */
  all?: { count: number; onSelect: () => void }
  /** Optional trailing control (e.g. Select Mode `Done` button). */
  trailing?: React.ReactNode
  /** The actions: `BulkButton`s, destructive last. */
  children: React.ReactNode
  className?: string
}) {
  const status = useRef<HTMLSpanElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const clearanceToken = useRef<symbol | null>(null)
  const hadFocus = useRef(false)
  const open = count > 0 || active
  const clampedOffPage = Math.min(Math.max(0, offPage), count)
  const off = offPageCount(clampedOffPage)
  const onPageSelected = count - clampedOffPage
  const everything = Boolean(
    all &&
      all.count > 0 &&
      count >= all.count &&
      (!page || onPageSelected >= page.count)
  )
  const selected =
    count > 0
      ? `${everything ? "All " : ""}${num(count)} ${count === 1 ? noun.one : noun.other} selected`
      : `Select ${noun.other}`
  const what = off ? `${selected} · ${off}` : selected

  const isInline = variant === "inline"
  const isFooter = variant === "footer"
  // The shell's foot, once mounted (never inside a docs example): the bar
  // is anchored to it and floats above it.
  const anchor = useRef<HTMLSpanElement>(null)
  const [band, setBand] = useState<HTMLElement | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (!isFooter) return
    const slot = document.getElementById("shell-foot")
    if (!slot || anchor.current?.closest("[data-slot=example]")) return
    setBand(slot)
  }, [isFooter])
  const inBand = isFooter && band !== null

  // For floating modes (`sticky`, `footer`), keep mounted briefly during exit
  // animation; inline mode swaps synchronously with the table controls bar so
  // there is no overlap.
  const idle = count === 0
  const hasTrailing = Boolean(trailing)
  const [rendered, setRendered] = useState(open)
  const [wasOpen, setWasOpen] = useState(open)
  const [dotAnimated, setDotAnimated] = useState(false)
  const [prevCount, setPrevCount] = useState(count)
  const [wrapped, setWrapped] = useState(false)
  if (count !== prevCount) {
    setPrevCount(count)
    setDotAnimated(prevCount === 0 && count > 0)
  }
  const [snapshot, setSnapshot] = useState({
    selected,
    off,
    idle,
    hasTrailing,
    busy,
    trailing,
    children,
  })
  const justOpened = open && !wasOpen
  if (wasOpen !== open) setWasOpen(open)
  if (open && !rendered) setRendered(true)
  if (
    open &&
    (justOpened ||
      snapshot.selected !== selected ||
      snapshot.off !== off ||
      snapshot.idle !== idle ||
      snapshot.hasTrailing !== hasTrailing ||
      snapshot.busy !== busy)
  ) {
    setSnapshot({
      selected,
      off,
      idle,
      hasTrailing,
      busy,
      trailing,
      children,
    })
  }

  useEffect(() => {
    if (open || isInline || !rendered) return
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const timer = window.setTimeout(
      () => setRendered(false),
      reduced ? 0 : EXIT_MS
    )
    return () => window.clearTimeout(timer)
  }, [open, isInline, rendered])

  // Toggle body[data-has-bulk-bar] and sync --bulk-bar-height for floating
  // bars so toasts clear the active bar whether it sits on 1 row or wraps onto
  // 2+ rows at mid widths. Only shell-foot (`inBand`) bars set
  // `body[data-bulk-bar-in-band]` so `#main` adds bottom scroll clearance;
  // in-flow `sticky` bars already occupy space. Keyed on `open` rather than
  // `rendered` so clearance and toasts glide back during the 150ms exit
  // animation. Never shift page layout/toasts from docs examples.
  useIsomorphicLayoutEffect(() => {
    if (isInline || !open || anchor.current?.closest("[data-slot=example]"))
      return
    const token = Symbol("bulk-bar")
    clearanceToken.current = token
    const bar = barRef.current
    const updateHeight = () => {
      const next = bar ? Math.ceil(bar.offsetHeight) : 0
      const prev = activeBulkBars.get(token)
      if (prev && prev.height === next && prev.inBand === inBand) return
      activeBulkBars.set(token, { height: next, inBand })
      syncBulkBarClearance()
    }
    activeBulkBars.set(token, {
      height: bar ? Math.ceil(bar.offsetHeight) : 0,
      inBand,
    })
    syncBulkBarClearance()
    let observer: ResizeObserver | undefined
    if (bar && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateHeight)
      observer.observe(bar)
    }
    return () => {
      observer?.disconnect()
      clearanceToken.current = null
      activeBulkBars.delete(token)
      syncBulkBarClearance()
    }
  }, [open, isInline, inBand])

  // Keep --bulk-bar-height current when selection copy changes wrap state
  // even in environments without ResizeObserver.
  useIsomorphicLayoutEffect(() => {
    const token = clearanceToken.current
    if (!token || !activeBulkBars.has(token)) return
    const bar = barRef.current
    const next = bar ? Math.ceil(bar.offsetHeight) : 0
    const prev = activeBulkBars.get(token)
    if (prev && prev.height === next && prev.inBand === inBand) return
    activeBulkBars.set(token, { height: next, inBand })
    syncBulkBarClearance()
  }, [open, isInline, inBand, selected, off, hasTrailing])

  // Hide vertical dividers whenever the floating bar cannot fit on one row so
  // a `|` never hangs orphaned at narrow/mid widths (e.g. 640-850px). Measure
  // each group's intrinsic width independently of `<Line />` to avoid any
  // toggle oscillation.
  useIsomorphicLayoutEffect(() => {
    if (isInline || !rendered) return
    const bar = barRef.current
    const parent = bar?.parentElement
    if (!bar || !parent) return
    const check = () => {
      const parentW = parent.clientWidth
      const sideMargin = window.innerWidth >= 640 ? 48 : 32
      const avail = inBand ? parentW - sideMargin : parentW
      if (avail <= 0) return
      const chipEl = bar.querySelector<HTMLElement>('[data-slot="bulk-select"]')
      const actionsRow = bar.querySelector<HTMLElement>(
        '[data-slot="bulk-actions"] > fieldset'
      )
      const trailingEl = bar.querySelector<HTMLElement>(
        '[data-slot="bulk-trailing"]'
      )
      const chipW = chipEl?.offsetWidth ?? 0
      const actionChildren = actionsRow ? Array.from(actionsRow.children) : []
      const actionsW =
        actionChildren.reduce(
          (sum, child) =>
            sum + (child instanceof HTMLElement ? child.offsetWidth : 0),
          0
        ) +
        Math.max(0, actionChildren.length - 1) * 8
      const trailingW = trailingEl?.offsetWidth ?? 0
      const dividers = (trailingEl ? 2 : 1) * 25
      const needed = chipW + actionsW + trailingW + dividers + 26
      setWrapped(needed > avail + 1)
    }
    check()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(check)
    observer.observe(parent)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [isInline, rendered, inBand, selected, off, hasTrailing])

  // No Tab stop hides under the floating bar: whatever takes focus behind
  // it (the pager, the last rows) scrolls clear of it, 8px above.
  useEffect(() => {
    if (isInline || !open) return
    let frame = 0
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const bar = barRef.current
        if (!bar || bar.contains(target) || !target.isConnected) return
        const b = bar.getBoundingClientRect()
        const r = target.getBoundingClientRect()
        const over = r.bottom - (b.top - 8)
        if (
          over <= 0 ||
          r.top >= b.bottom ||
          r.right <= b.left ||
          r.left >= b.right
        )
          return
        scrollerOf(target)?.scrollBy({ top: over })
      })
    }
    document.addEventListener("focusin", onFocusIn)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", onFocusIn)
    }
  }, [isInline, open])

  // The bar closes with its buttons: if focus was in it, hand it to the
  // table instead of dropping it to <body>.
  useEffect(() => {
    if (open || !hadFocus.current) return
    hadFocus.current = false
    const active = document.activeElement
    const insideOrLost =
      !active ||
      active === document.body ||
      !active.isConnected ||
      Boolean(barRef.current?.contains(active))
    if (insideOrLost)
      tableHome(status.current)?.focus({ preventScroll: true })
  }, [open, count])

  const shownSelected = open ? selected : snapshot.selected
  const shownOff = open ? off : snapshot.off
  const shownIdle = open ? idle : snapshot.idle
  const shownTrailing = open ? trailing : snapshot.trailing
  const shownChildren = open ? children : snapshot.children
  const shownTitle = shownOff ? `${shownSelected} · ${shownOff}` : shownSelected
  const shouldRender = isInline ? open : rendered

  const label = (
    <span
      onPointerEnter={titleWhenCut(shownTitle)}
      className="min-w-0 truncate text-sm tabular-nums"
    >
      <span
        className={cn(shownIdle ? "text-muted-foreground" : "font-medium")}
        aria-hidden
      >
        {shownSelected}
      </span>
      {shownOff ? (
        <span className="text-muted-foreground" aria-hidden>
          {` · ${shownOff}`}
        </span>
      ) : null}
    </span>
  )
  // Nothing ticked yet (Select Mode just entered): propagate real disabled
  // state via <fieldset disabled> + BulkBarIdle so every button variant wears
  // the uniform disabled look without compounding opacities.
  const actions = (
    <BulkBarIdle.Provider value={shownIdle}>
      <fieldset
        disabled={shownIdle || undefined}
        className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
      >
        {shownChildren}
      </fieldset>
    </BulkBarIdle.Provider>
  )
  const clear = !shownIdle ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label="Clear selection"
      onClick={onClear}
      className="px-2 font-normal text-muted-foreground has-data-[icon=inline-start]:pl-2 has-[>svg:first-child:not(:last-child)]:pl-2"
    >
      <XIcon data-icon="inline-start" aria-hidden />
      Clear
    </Button>
  ) : null

  // The floating bar's first group: the selection, and what can change it.
  const chip = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="label"
            data-slot="bulk-select"
            className={cn(CHIP, shownIdle && "text-muted-foreground")}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {!shownIdle ? (
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full bg-foreground",
                dotAnimated &&
                  "animate-in fade-in-0 zoom-in-50 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
              )}
            />
          ) : null}
          <span
            onPointerEnter={titleWhenCut(shownTitle)}
            className="min-w-0 truncate"
          >
            {shownSelected}
            {shownOff ? (
              <span className="font-normal text-muted-foreground group-hover/button:text-foreground group-aria-expanded/button:text-foreground">{` · ${shownOff}`}</span>
            ) : null}
          </span>
        </span>
        <ChevronDownIcon
          aria-hidden
          className="text-muted-foreground transition-[color,rotate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground group-not-disabled/button:group-not-aria-disabled/button:group-aria-expanded/button:text-foreground group-aria-expanded/button:rotate-180"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" sideOffset={10}>
        {page ? (
          <DropdownMenuItem
            disabled={page.only || page.count === 0}
            onClick={page.onSelect}
          >
            Select this page ({num(page.count)})
          </DropdownMenuItem>
        ) : null}
        {all ? (
          <DropdownMenuItem
            disabled={everything || all.count === 0}
            onClick={all.onSelect}
          >
            Select all {num(all.count)}
          </DropdownMenuItem>
        ) : null}
        {page || all ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem disabled={shownIdle} onClick={onClear}>
          Clear selection
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const bar = shouldRender ? (
    <div
      ref={barRef}
      data-slot="bulk-bar"
      data-variant={variant}
      data-state={open ? "open" : "closed"}
      data-badge-size="regular"
      role={open ? "region" : undefined}
      aria-label={open ? "Bulk actions" : undefined}
      aria-busy={open && busy ? true : undefined}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      onFocus={() => {
        if (open) hadFocus.current = true
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget as Node)
        )
          hadFocus.current = false
      }}
      className={cn(
        isInline
          ? "flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted py-0.5 pr-1 pl-3 text-sm text-foreground animate-in fade-in-0 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none"
          : cn(
              "mx-auto flex min-h-12 w-max flex-wrap items-center gap-y-2 rounded-xl border border-popup-line bg-floating-bar bg-clip-border px-3 py-1.5 text-sm text-popover-foreground shadow-popup outline-hidden backdrop-blur-md duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none motion-reduce:transition-none max-md:gap-x-3 max-sm:grid",
              shownTrailing
                ? "max-sm:grid-cols-[minmax(0,1fr)_auto]"
                : "max-sm:grid-cols-1",
              wrapped && "gap-x-3",
              inBand
                ? "absolute inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 max-w-[calc(100%-2*var(--page-px))] max-sm:w-[calc(100%-2*var(--page-px))]"
                : "sticky bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-20 max-w-full max-sm:w-full",
              open
                ? "animate-in fade-in-0 zoom-in-[0.98] slide-in-from-bottom-3"
                : "pointer-events-none animate-out fade-out-0 zoom-out-[0.98] fill-mode-forwards slide-out-to-bottom-3"
            ),
        // Touch: match FormBar's 40px buttons & links (the chip and Done carry
        // their own data-slot, so match both native buttons and [data-slot=button]).
        "pointer-coarse:[&_:is(button,[data-slot=button])]:h-10 pointer-coarse:[&_:is(button,[data-slot=button]):not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
        className
      )}
    >
      <BulkBarVariant value={variant}>
        {isInline ? (
          <>
            <div className="flex max-w-full min-w-0 items-center gap-2">
              {label}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {actions}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {clear}
              {shownTrailing}
            </div>
          </>
        ) : (
          // Phone: the chip and Done share the first line, the actions wrap under.
          <>
            {chip}
            <Line hidden={wrapped} />
            <div
              data-slot="bulk-actions"
              className="flex min-w-0 max-sm:col-span-full max-sm:row-start-2"
            >
              {actions}
            </div>
            {shownTrailing ? (
              <>
                <Line hidden={wrapped} />
                <div
                  data-slot="bulk-trailing"
                  className="flex items-center gap-2 sm:ml-auto max-sm:col-start-2 max-sm:row-start-1 max-sm:justify-self-end"
                >
                  {shownTrailing}
                </div>
              </>
            ) : null}
          </>
        )}
      </BulkBarVariant>
    </div>
  ) : null

  return (
    <>
      <span ref={anchor} hidden />
      <span ref={status} className="sr-only" role="status">
        {count ? what : notice}
      </span>
      {inBand && band && bar ? createPortal(bar, band) : bar}
    </>
  )
}

/**
 * One bulk action at a time, guarded inside the action (not only on the
 * button), so a ⌘K command or a double click can't send it twice.
 *
 * A failure must say so. Give `failed` ("Could not pause 3 items": always
 * "Could not <verb> <what>") and a failure is one error toast with that
 * title and the reason; the selection stays, so the operator can retry.
 * Without it `run` rethrows, for a ConfirmDialog's `onConfirm`, which shows
 * the error inside the dialog.
 */
export function useBulkRunner() {
  const running = useRef<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const run = useCallback(
    async (
      name: string,
      action: () => Promise<unknown> | unknown,
      options?: { failed?: string }
    ) => {
      if (running.current) return
      running.current = name
      setBusy(name)
      try {
        await withMinDuration(() => action(), MIN_ACTION_MS)
      } catch (err) {
        if (!options?.failed) throw err
        toast.add({
          title: options.failed,
          description: describeError(err),
          type: "error",
        })
      } finally {
        running.current = null
        setBusy(null)
      }
    },
    []
  )
  return { busy, run }
}

/**
 * A BulkBar action: an outline `h-8` button in the floating bar, a ghost
 * `h-7` one in the inline bar above a table. `busy` spins it; `busy` or
 * `blocked` makes it `aria-disabled` so it keeps focus instead of dropping it.
 */
export function BulkButton({
  busy = false,
  blocked = false,
  destructive = false,
  icon,
  onClick,
  children,
}: {
  busy?: boolean
  blocked?: boolean
  destructive?: boolean
  /** A lucide icon element; the spinner takes its place while busy. */
  icon?: React.ReactNode
  onClick: () => void
  children: React.ReactNode
}) {
  const shownBusy = useMinimumBusy(Boolean(busy), MIN_ACTION_MS)
  const idle = useContext(BulkBarIdle)
  const inert = shownBusy || blocked || idle
  const inline = useContext(BulkBarVariant) === "inline"
  return (
    <Button
      type="button"
      variant={
        destructive
          ? inline
            ? "ghost-danger"
            : "outline-danger"
          : inline
            ? "ghost"
            : "outline"
      }
      size={inline ? "sm" : "default"}
      disabled={idle || undefined}
      aria-disabled={inert || undefined}
      aria-busy={shownBusy || undefined}
      onClick={() => {
        if (!inert) onClick()
      }}
    >
      {shownBusy ? <Spinner data-icon="inline-start" aria-hidden /> : icon}
      {children}
    </Button>
  )
}

/** The nearest ancestor of `el` that scrolls vertically (else the page). */
function scrollerOf(el: HTMLElement): Element | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    )
      return node
  }
  return document.scrollingElement
}

/**
 * Where focus goes when a table's own control vanishes (the BulkBar after an
 * action, a ConfirmDialog whose opener is gone): the table of the
 * ListTable / DataTable around `from` (`[data-table-home]`, focusable with
 * tabIndex -1), whichever rendering is on screen (table or phone list).
 */
export function tableHome(from: Element | null): HTMLElement | null {
  const root =
    from?.closest("[data-slot=list-table],[data-slot=data-table]") ??
    (from?.matches("[data-slot=list-table],[data-slot=data-table]")
      ? from
      : null)
  if (!root) return null
  const homes = Array.from(
    root.querySelectorAll<HTMLElement>("[data-table-home]")
  )
  return homes.find((el) => el.getClientRects().length > 0) ?? null
}
