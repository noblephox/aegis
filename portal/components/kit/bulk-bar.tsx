"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { createPortal, flushSync } from "react-dom"
import { ChevronDownIcon, XIcon } from "lucide-react"

import { titleWhenCut } from "@/components/kit/cut-text"
import {
  activeBulkBars,
  syncFootRoom,
  useFocusClearOf,
} from "@/components/kit/foot-room"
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
import { nounFor, num, plural, type Noun } from "@/lib/format"
import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"
import { afterMotion, DURATION } from "@/lib/motion"
import { offPageCount } from "@/lib/selection"
import { cn } from "@/lib/utils"

const EXIT_MS = DURATION.fold

/**
 * How many are selected is a value with a menu, not an action: a quiet fill
 * without an edge (`secondary`) beside the outlined buttons. Its fills live in
 * the variant, never here: a className hover written on another variant chain
 * does not replace the variant's own and loses on CSS order (e2e/hover-direction).
 */
const CHIP =
  "max-w-full min-w-0 shrink justify-between tabular-nums col-start-1 row-start-1 justify-self-start"

/** The chip's own width with the note about other pages, and without it, however it is cut or hidden now. */
function chipWidths(chip: HTMLElement | null) {
  if (!chip) return { full: 0, bare: 0 }
  const notes = chip.querySelectorAll<HTMLElement>("[data-note]")
  const widthWith = (display: string) => {
    for (const note of notes) note.style.display = display
    return chip.offsetWidth
  }
  chip.style.width = "max-content"
  chip.style.maxWidth = "none"
  chip.style.flexShrink = "0"
  const widths = { full: widthWith("inline"), bare: widthWith("none") }
  for (const name of ["width", "max-width", "flex-shrink"])
    chip.style.removeProperty(name)
  for (const note of notes) note.style.removeProperty("display")
  return widths
}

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
const hasResizeObserver = () => typeof ResizeObserver !== "undefined"

/** Which bar a BulkButton sits in: it is a ghost button in the inline one. */
const BulkBarVariant = createContext<"sticky" | "inline" | "footer">("sticky")
/** True while Select Mode is open with zero rows selected yet. */
const BulkBarIdle = createContext(false)
/** True while "Select all N" fetches its ids: an action would miss them. */
const BulkBarWaiting = createContext(false)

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
 * - `variant="inline"`: a tinted row in the page flow ("N selected",
 *   the actions, Clear).
 * - Both floating bars lift toasts (`data-has-bulk-bar`), keep an
 *   always-mounted live region (`role="status"`) so selections and resets
 *   are announced, and restore focus to `tableHome` when emptied.
 */
export function BulkBar({
  count,
  noun = "row",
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
  /** What a row is: "rule", or `{ one: "policy", other: "policies" }`. */
  noun?: Noun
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
  /**
   * "Select all N" in the chip's menu: every row the filter matches. `busy`:
   * their ids are on their way, so the chip spins and the actions wait.
   */
  all?: { count: number; busy?: boolean; onSelect: () => void }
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
      ? `${everything ? "All " : ""}${plural(count, noun)} selected`
      : `Select ${nounFor(0, noun)}`
  // The widest the count can say here: its room is kept, so that no tick moves
  // the bar's edges or its buttons.
  const most = Math.max(all?.count ?? page?.count ?? 99, count)
  const widest = `${all ? "All " : ""}${plural(most, noun)} selected`
  const what = off ? `${selected} · ${off}` : selected
  const waiting = open && Boolean(all?.busy)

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
  // Two rows (always on a phone), and whether the off-page note has room.
  const [stacked, setStacked] = useState(false)
  const measured = useRef(false)
  const [noteFits, setNoteFits] = useState(true)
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
    // Counted as the table's checkbox column is (row-select.tsx), so both go
    // in one restyle of the page.
    return afterMotion(reduced ? 0 : EXIT_MS, () => setRendered(false))
  }, [open, isInline, rendered])

  // Mark data-has-bulk-bar and sync --bulk-bar-height (foot-room.ts) for floating
  // bars so toasts clear the active bar whether it sits on 1 row or wraps onto
  // 2+ rows at mid widths. Only shell-foot (`inBand`) bars set
  // `data-bulk-bar-in-band` so `#main` adds bottom scroll clearance;
  // in-flow `sticky` bars already occupy space. Keyed on `open` rather than
  // `rendered` so clearance and toasts glide back during the exit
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
      syncFootRoom()
    }
    // The observer calls once after this commit's own layout, before its
    // paint: reading the height here would force a layout of the whole page.
    activeBulkBars.set(token, {
      height: bar && !hasResizeObserver() ? Math.ceil(bar.offsetHeight) : 0,
      inBand,
    })
    syncFootRoom()
    let observer: ResizeObserver | undefined
    if (bar && hasResizeObserver()) {
      observer = new ResizeObserver(updateHeight)
      observer.observe(bar)
    }
    return () => {
      observer?.disconnect()
      clearanceToken.current = null
      activeBulkBars.delete(token)
      syncFootRoom()
    }
  }, [open, isInline, inBand])

  // Keep --bulk-bar-height current when selection copy changes wrap state
  // even in environments without ResizeObserver.
  useIsomorphicLayoutEffect(() => {
    const token = clearanceToken.current
    if (!token || !activeBulkBars.has(token) || hasResizeObserver()) return
    const bar = barRef.current
    const next = bar ? Math.ceil(bar.offsetHeight) : 0
    const prev = activeBulkBars.get(token)
    if (prev && prev.height === next && prev.inBand === inBand) return
    activeBulkBars.set(token, { height: next, inBand })
    syncFootRoom()
  }, [open, isInline, inBand, selected, off, hasTrailing])

  // What gives way when the floating bar is too wide: first the note about
  // other pages, whole; only then does it take two rows, the chip and Done
  // above the actions. Measured from each group's own width, never from how
  // it is laid out now, so the bar cannot flip back and forth.
  useIsomorphicLayoutEffect(() => {
    if (isInline || !open) {
      measured.current = false
      return
    }
    const bar = barRef.current
    const parent = bar?.parentElement
    if (!bar || !parent) return
    const check = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(parent)
      const parentW =
        parent.clientWidth -
        (parseFloat(paddingLeft) || 0) -
        (parseFloat(paddingRight) || 0)
      const phone = window.innerWidth < 640
      const sideMargin = phone ? 32 : 48
      const avail = inBand ? parentW - sideMargin : parentW
      if (avail <= 0) return
      const chipEl = bar.querySelector<HTMLElement>('[data-slot="bulk-select"]')
      const actionsRow = bar.querySelector<HTMLElement>(
        '[data-slot="bulk-actions"] > fieldset'
      )
      const trailingEl = bar.querySelector<HTMLElement>(
        '[data-slot="bulk-trailing"]'
      )
      const actionChildren = actionsRow ? Array.from(actionsRow.children) : []
      const actionsW =
        actionChildren.reduce(
          (sum, child) =>
            sum + (child instanceof HTMLElement ? child.offsetWidth : 0),
          0
        ) +
        Math.max(0, actionChildren.length - 1) * 8
      const trailingW = trailingEl?.offsetWidth ?? 0
      // Borders and padding (18px), and 2px for widths rounded down.
      const room = avail - 20
      const chip = chipWidths(chipEl)
      const others = actionsW + trailingW
      const gaps = trailingEl ? 2 : 1
      // Below 768px the lines go and 12px gaps are left. The note does not
      // come back into that room: narrower never shows more.
      const gap = window.innerWidth >= 768 ? 25 : 12
      const oneRow = !phone && chip.bare + others + gaps * gap <= room
      const besideNote = oneRow
        ? others + gaps * 25
        : trailingEl
          ? trailingW + 12
          : 0
      setStacked(!oneRow)
      setNoteFits(chip.full + besideNote <= room)
    }
    // As it opens, the whole page is about to be laid out anyway: the observer
    // measures after that and before the paint. A new count while it is open
    // is measured here, so the note never shows for a frame too many.
    if (measured.current || !hasResizeObserver()) check()
    measured.current = true
    if (!hasResizeObserver()) return
    const observer = new ResizeObserver(() => flushSync(check))
    observer.observe(parent)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [isInline, open, inBand, selected, off, hasTrailing])

  useFocusClearOf(barRef, open && !isInline)

  // Nothing is selected any more (the action took the rows out of the list):
  // the bar closes with its buttons, or in Select Mode turns them off. If focus
  // was on one, hand it to the table instead of dropping it to <body>.
  useEffect(() => {
    if (count > 0 || !hadFocus.current) return
    if (!open) hadFocus.current = false
    const active = document.activeElement
    const insideOrLost =
      !active ||
      active === document.body ||
      !active.isConnected ||
      (open
        ? active.matches(":disabled")
        : Boolean(barRef.current?.contains(active)))
    if (insideOrLost) tableHome(status.current)?.focus({ preventScroll: true })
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
      <BulkBarWaiting.Provider value={waiting}>
        <fieldset
          disabled={shownIdle || undefined}
          className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
        >
          {shownChildren}
        </fieldset>
      </BulkBarWaiting.Provider>
    </BulkBarIdle.Provider>
  )
  const clear = !shownIdle ? (
    <Button
      type="button"
      variant="ghost"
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
            variant="secondary"
            data-slot="bulk-select"
            className={cn(CHIP, shownIdle && "text-muted-foreground")}
          />
        }
      >
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)] truncate text-left">
          <span
            onPointerEnter={titleWhenCut(shownTitle)}
            className="min-w-0 truncate"
          >
            {shownSelected}
            {shownOff ? (
              <span
                data-slot="bulk-note"
                data-note
                className={cn(
                  "font-normal text-muted-foreground transition-colors duration-150 ease-out group-hover/button:text-foreground group-aria-expanded/button:text-foreground",
                  !noteFits && "hidden"
                )}
              >{` · ${shownOff}`}</span>
            ) : null}
          </span>
          <span
            aria-hidden
            data-text={widest}
            className="invisible h-0 before:content-[attr(data-text)]"
          >
            {shownOff ? (
              <span
                data-note
                data-text={` · ${shownOff}`}
                className={cn(
                  "font-normal before:content-[attr(data-text)]",
                  !noteFits && "hidden"
                )}
              />
            ) : null}
          </span>
        </span>
        {waiting ? (
          <Spinner aria-hidden className="text-muted-foreground" />
        ) : (
          <ChevronDownIcon
            aria-hidden
            className="text-muted-foreground transition-[color,rotate] duration-150 ease-out group-not-disabled/button:group-not-aria-disabled/button:group-hover/button:text-foreground group-aria-expanded/button:rotate-180 group-not-disabled/button:group-not-aria-disabled/button:group-aria-expanded/button:text-foreground"
          />
        )}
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
      aria-busy={(open && busy) || waiting || undefined}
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
          ? "flex animate-in flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-muted p-1 pl-3 text-sm text-foreground duration-150 ease-out fade-in-0 motion-reduce:animate-none"
          : cn(
              "mx-auto flex w-max items-center gap-y-2 rounded-xl border border-popup-line bg-floating-bar bg-clip-border p-2 text-sm text-popover-foreground shadow-popup outline-hidden backdrop-blur-md transition-[opacity,translate,scale] duration-200 ease-drawer motion-reduce:transition-none max-md:gap-x-3 max-sm:grid starting:translate-y-3 starting:scale-[0.98] starting:opacity-0",
              shownTrailing ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-1",
              stacked && "grid gap-x-3",
              inBand
                ? "absolute inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 max-w-[calc(100%-2*var(--page-px))] max-sm:w-[calc(100%-2*var(--page-px))]"
                : "sticky bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-20 max-w-full max-sm:w-full",
              // A transition, not keyframes: it turns round where it is.
              !open &&
                "pointer-events-none translate-y-3 scale-[0.98] opacity-0"
            ),
        // Touch: FormBar's wider buttons & links (the chip and Done carry their
        // own data-slot, so match both native buttons and [data-slot=button]).
        "pointer-coarse:[&_:is(button,[data-slot=button]):not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4",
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
          // On a phone, and when one row is too narrow (a grid): the chip and
          // Done share the first line, the actions wrap under.
          <>
            {chip}
            <Line hidden={stacked} />
            <div
              data-slot="bulk-actions"
              className={cn(
                "col-span-full row-start-2 flex min-w-0",
                !stacked && "sm:shrink-0"
              )}
            >
              {actions}
            </div>
            {shownTrailing ? (
              <>
                <Line hidden={stacked} />
                <div
                  data-slot="bulk-trailing"
                  className="col-start-2 row-start-1 ml-auto flex shrink-0 items-center gap-2"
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
        {waiting && all
          ? `Selecting all ${plural(all.count, noun)}`
          : count
            ? what
            : notice}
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
  const waiting = useContext(BulkBarWaiting)
  const inert = shownBusy || blocked || idle || waiting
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
