"use client"

import { useEffect, useId, useRef, useState } from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"

/**
 * A next/link that prefetches on intent (hover, keyboard focus, a touch)
 * instead of on sight. Next prefetches every link that scrolls into view and
 * does it again after each `router.refresh()`, so a polled page full of row
 * links refetched every route it links to on every poll. RowLink and
 * EntityChip use it; use it for any link a refreshing page renders many of.
 * (Next's own pattern: `prefetch={false}` until intent, then the default.)
 */
export function IntentLink({
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...props
}: Omit<React.ComponentProps<typeof Link>, "prefetch">) {
  const [intent, setIntent] = useState(false)
  return (
    <Link
      {...props}
      prefetch={intent ? null : false}
      onMouseEnter={(event) => {
        setIntent(true)
        onMouseEnter?.(event)
      }}
      onFocus={(event) => {
        setIntent(true)
        onFocus?.(event)
      }}
      onTouchStart={(event) => {
        setIntent(true)
        onTouchStart?.(event)
      }}
    />
  )
}

/**
 * A row that opens something is clickable as a whole (docs/DESIGN_GUIDELINES.md › Rows that
 * open). No chevron, no arrow: the row gets `row-host` (kit.css: hover
 * background — unified `--table-hover` for table/list rows and clickable cards,
 * `--accent` for popover rows — pointer, `position: relative`) and one
 * `RowLink` inside, a real link stretched over the whole row. Because it is a real <a>:
 *
 * - Tab focuses the row (one stop per row), the focus ring (2px, full
 *   `ring` colour, like Segmented's inset ring) is drawn inside the row, Enter opens it, ↑/↓ move to the previous/next row;
 * - ⌘/Ctrl-click, middle-click, "Open in new tab" and the URL preview all
 *   work as on any link;
 * - its accessible name is `label` ("Open invoice 2041").
 *
 * Chips, buttons and inputs inside the row sit above the link (`row-host`
 * lifts them), so they keep their own click and their own focus. Put the
 * RowLink in a cell that is always visible (ListTable and DataTable do this
 * for you) and before the row's other controls, so Tab reaches the row first.
 *
 *   <TableRow className="row-host">
 *     <TableCell><RowLink href={`/items/${item.id}`} label={`Open ${item.name}`} />...</TableCell>
 *     ...
 *   </TableRow>
 *
 *   <li className="row-host ..."><RowLink href=... label=... />...</li>
 *
 * Rows that open nothing get neither: no hover, no pointer, so a clickable
 * row is recognisable.
 *
 * It prefetches its route on hover or focus, not on sight (IntentLink): a
 * polled list doesn't refetch every row's page on every poll.
 */
export function RowLink({
  href: target,
  label,
  description,
  className,
}: {
  href: string
  /** The accessible name: "Open <thing>". Short: it is read at every Tab stop. */
  label: string
  /**
   * Read after the name (`aria-describedby`), once, after a pause: the
   * sentences that would make the name long. The text sits in a `hidden`
   * span, so it is not read again when browsing the row's cells.
   */
  description?: string | null
  /** E.g. `z-20` to cover a sticky cell. */
  className?: string
}) {
  const id = useId()
  const linkRef = useRef<HTMLAnchorElement>(null)
  usePassiveBadgeClickForward(linkRef)
  return (
    <>
      <IntentLink
        ref={linkRef}
        href={target}
        aria-label={label}
        aria-describedby={description ? id : undefined}
        data-row-link=""
        onKeyDown={onRowLinkKey}
        className={cn(
          "absolute inset-0 rounded-[inherit] outline-none transition-[box-shadow] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          className
        )}
      />
      {description ? (
        <span id={id} hidden>
          {description}
        </span>
      ) : null}
    </>
  )
}

/**
 * Button sibling to `RowLink` for drawer/dialog-backed tables (`onRowOpen`)
 * and Select Mode whole-row toggling. Stretches over the `.row-host` row with
 * the same keyboard focus ring and `↑`/`↓` row navigation while keeping inner
 * buttons, menus, and chips clickable above it.
 */
export function RowAction({
  onClick,
  label,
  description,
  pressed,
  current,
  tabIndex,
  ariaHidden,
  preventShiftTextSelect = false,
  className,
}: {
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  /** Accessible name ("Inspect worker 01", "Select worker 01"). */
  label: string
  description?: string | null
  /** Optional `aria-pressed` when used as a toggle (e.g. Select Mode). */
  pressed?: boolean
  /** Marks the row as currently active/inspected (`aria-current="true"`). */
  current?: boolean
  /** Optional `tabIndex` (e.g. `-1` in Select Mode where the row checkbox owns Tab focus). */
  tabIndex?: number
  /** Hide from assistive tech when a sibling control (e.g. SelectCell checkbox) owns row a11y. */
  ariaHidden?: boolean
  /** Prevent Shift+click from highlighting text across rows during range selection. */
  preventShiftTextSelect?: boolean
  className?: string
}) {
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  usePassiveBadgeClickForward(buttonRef)
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={ariaHidden ? undefined : label}
        aria-describedby={!ariaHidden && description ? id : undefined}
        aria-pressed={ariaHidden ? undefined : pressed}
        aria-current={ariaHidden ? undefined : current || undefined}
        aria-hidden={ariaHidden || undefined}
        // Written out: Safari focuses a clicked button only with a tabindex,
        // and the dialog it opens gives the focus back to what had it.
        tabIndex={ariaHidden ? -1 : (tabIndex ?? 0)}
        data-row-link=""
        onMouseDown={
          ariaHidden || preventShiftTextSelect
            ? (event) => {
                if (ariaHidden || event.shiftKey) event.preventDefault()
              }
            : undefined
        }
        onClick={onClick}
        onKeyDown={ariaHidden ? undefined : onRowArrowKey}
        className={cn(
          "absolute inset-0 cursor-pointer rounded-[inherit] border-0 bg-transparent p-0 outline-none transition-[box-shadow] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          className
        )}
      />
      {!ariaHidden && description ? (
        <span id={id} hidden>
          {description}
        </span>
      ) : null}
    </>
  )
}

/**
 * Passive tags/badges sit at z-index: 1 above RowLink so hovering them keeps
 * the arrow cursor and native `title` tooltips; forward clicks on passive
 * (non-interactive) tags/badges back to the host RowLink / RowAction so they
 * never create dead click zones in clickable rows.
 */
const INTERACTIVE_IN_ROW =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="checkbox"], [role="switch"], [role="combobox"], [data-overflow-more]'

function usePassiveBadgeClickForward(
  linkRef: React.RefObject<HTMLElement | null>
) {
  useEffect(() => {
    const link = linkRef.current
    const host = link?.closest(".row-host")
    if (!link || !host) return
    const passiveBadgeFor = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null
      if (target.closest("[data-row-link]")) return null
      const badge = target.closest('[data-slot="tag"], [data-slot="badge"]')
      if (!badge || badge.closest(".row-host") !== host) return null
      const interactive = target.closest(INTERACTIVE_IN_ROW)
      if (interactive && host.contains(interactive)) return null
      return badge
    }
    const onClick = (event: Event) => {
      const mouse = event as MouseEvent
      if (mouse.defaultPrevented || mouse.button !== 0) return
      if (!passiveBadgeFor(mouse.target)) return
      const sel = window.getSelection()
      if (sel && sel.type === "Range" && sel.toString().length > 0) return
      mouse.stopPropagation()
      if (
        link instanceof HTMLAnchorElement &&
        (mouse.metaKey || mouse.ctrlKey)
      ) {
        window.open(link.href, "_blank", "noopener,noreferrer")
        return
      }
      // As if the row itself was pressed: the focus comes back to it.
      link.focus({ preventScroll: true })
      link.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          view: window,
          button: mouse.button,
          ctrlKey: mouse.ctrlKey,
          shiftKey: mouse.shiftKey,
          altKey: mouse.altKey,
          metaKey: mouse.metaKey,
        })
      )
    }
    const onAuxClick = (event: Event) => {
      const mouse = event as MouseEvent
      if (mouse.defaultPrevented || mouse.button !== 1) return
      if (!(link instanceof HTMLAnchorElement)) return
      if (!passiveBadgeFor(mouse.target)) return
      mouse.stopPropagation()
      window.open(link.href, "_blank", "noopener,noreferrer")
    }
    host.addEventListener("click", onClick)
    host.addEventListener("auxclick", onAuxClick)
    return () => {
      host.removeEventListener("click", onClick)
      host.removeEventListener("auxclick", onAuxClick)
    }
  }, [linkRef])
}

/** The host of a row link: the nearest `row-host` ancestor. */
function hostOf(el: Element) {
  return el.closest(".row-host")
}

function isGridHost(host: Element): boolean {
  return (
    host.closest('[data-slot="card-grid"]') !== null ||
    host.parentElement?.getAttribute("data-slot") === "link-card"
  )
}

function siblingRowHosts(host: Element): Element[] {
  const parent = host.parentElement
  if (!parent) return []
  const direct = Array.from(parent.children).filter((el) =>
    el.classList.contains("row-host")
  )
  if (direct.length > 1) return direct
  // A `.row-host` wrapped inside a `<li>` (e.g. `EntityRow` in `<ul>` or `CappedList`)
  // or a `[data-slot="link-card"]` (e.g. `LinkCard` in `CardGrid` or a card container):
  // sibling rows/cards live in the enclosing container's children.
  if (
    (parent.tagName === "LI" ||
      parent.getAttribute("data-slot") === "link-card") &&
    parent.parentElement
  ) {
    const wrapped: Element[] = []
    for (const item of Array.from(parent.parentElement.children)) {
      if (item.classList.contains("row-host")) {
        wrapped.push(item)
      } else {
        const inner = item.querySelector(":scope > .row-host")
        if (inner) wrapped.push(inner)
      }
    }
    if (wrapped.length > 1) return wrapped
  }
  const cardGrid = host.closest('[data-slot="card-grid"]')
  if (cardGrid) {
    return Array.from(
      cardGrid.querySelectorAll<HTMLElement>(".row-host")
    ).filter((el) => !el.closest("[hidden]"))
  }
  return direct
}

function moveRowFocus(current: HTMLElement, step: 1 | -1): boolean {
  const host = hostOf(current)
  if (!host) return false
  // Inside `TreeList`, let the tree's own `onKeyDown` walk all `[data-slot="tree-row"]`
  // items uniformly so linked rows never skip unlinked folder buttons.
  if (host.closest('[data-slot="tree-list"]')) return false
  const hosts = siblingRowHosts(host)
  const index = hosts.indexOf(host)
  if (index === -1) return false
  const next = hosts[index + step]
  const nextLink = next?.querySelector<HTMLElement>(
    '[data-row-link]:not([aria-hidden="true"])'
  )
  if (!nextLink) return false
  nextLink.focus()
  return true
}

function arrowStepForKey(el: HTMLElement, key: string): 1 | -1 | null {
  if (key === "ArrowDown") return 1
  if (key === "ArrowUp") return -1
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const host = hostOf(el)
    if (host && isGridHost(host)) {
      return key === "ArrowRight" ? 1 : -1
    }
  }
  return null
}

function onRowArrowKey(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const step = arrowStepForKey(event.currentTarget, event.key)
  if (step === null) return
  if (moveRowFocus(event.currentTarget, step)) {
    event.preventDefault()
  }
}

function onRowLinkKey(event: React.KeyboardEvent<HTMLAnchorElement>) {
  const link = event.currentTarget
  if (
    event.key === "Enter" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  ) {
    // Same as the browser's own Enter-on-a-link, made explicit so it
    // behaves identically everywhere (and in tests). Modified Enter keeps
    // the browser's new-tab/new-window handling.
    event.preventDefault()
    link.click()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const step = arrowStepForKey(link, event.key)
  if (step === null) return
  if (moveRowFocus(link, step)) {
    event.preventDefault()
  }
}
