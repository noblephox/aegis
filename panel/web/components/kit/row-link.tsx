"use client"

import { useId, useState } from "react"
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
 * background, pointer, `position: relative`) and one `RowLink` inside, a real
 * link stretched over the whole row. Because it is a real <a>:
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
  return (
    <>
      <IntentLink
        href={target}
        aria-label={label}
        aria-describedby={description ? id : undefined}
        data-row-link=""
        onKeyDown={onRowLinkKey}
        className={cn(
          "absolute inset-0 rounded-[inherit] outline-none transition-[box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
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
  return (
    <>
      <button
        type="button"
        aria-label={ariaHidden ? undefined : label}
        aria-describedby={!ariaHidden && description ? id : undefined}
        aria-pressed={ariaHidden ? undefined : pressed}
        aria-current={ariaHidden ? undefined : current || undefined}
        aria-hidden={ariaHidden || undefined}
        tabIndex={ariaHidden ? -1 : tabIndex}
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
          "absolute inset-0 cursor-pointer rounded-[inherit] border-0 bg-transparent p-0 outline-none transition-[box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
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

/** The host of a row link: the nearest `row-host` ancestor. */
function hostOf(el: Element) {
  return el.closest(".row-host")
}

function siblingRowHosts(host: Element): Element[] {
  const tree = host.closest('[data-slot="tree-list"]')
  if (tree) {
    return Array.from(tree.querySelectorAll<HTMLElement>(".row-host")).filter(
      (el) => !el.closest("[hidden]")
    )
  }
  const parent = host.parentElement
  if (!parent) return []
  const direct = Array.from(parent.children).filter((el) =>
    el.classList.contains("row-host")
  )
  if (direct.length > 1) return direct
  // A `.row-host` wrapped inside a `<li>` (e.g. `EntityRow` in `<ul>` or `CappedList`):
  // sibling rows live in the enclosing list's `<li>` children.
  if (parent.tagName === "LI" && parent.parentElement) {
    const wrapped: Element[] = []
    for (const item of Array.from(parent.parentElement.children)) {
      if (item.classList.contains("row-host")) {
        wrapped.push(item)
      } else {
        const inner = item.querySelector(":scope > .row-host")
        if (inner) wrapped.push(inner)
      }
    }
    return wrapped
  }
  return direct
}

function moveRowFocus(current: HTMLElement, step: 1 | -1): boolean {
  const host = hostOf(current)
  if (!host) return false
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

function onRowArrowKey(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
  if (moveRowFocus(event.currentTarget, event.key === "ArrowDown" ? 1 : -1)) {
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
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
  if (moveRowFocus(link, event.key === "ArrowDown" ? 1 : -1)) {
    event.preventDefault()
  }
}
