"use client"

import { isValidElement, useId, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ChevronDownIcon } from "lucide-react"

import { LinkButton } from "@/components/kit/link-button"
import { Button } from "@/components/ui/button"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { listNoun, num, type NounForms } from "@/lib/format"
import { DURATION, EASE_OUT } from "@/lib/motion"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/*
 * Scale rules (docs/DESIGN_GUIDELINES.md §6): no list or panel grows unbounded.
 * Pick one per list:
 *   - a server-paged table: `ListTable` + `Pager`;
 *   - a short list on a detail page or card: `CappedList` (first `cap`
 *     rows, then an outline "Show all N <noun>" Button up to `maxExpand`, or
 *     a `moreHref` LinkButton to the full list view);
 *   - a list inside a fixed frame (popover, aside, Drawer, card body):
 *     `FadeScroll` (bounded height, scrolls inside).
 */

/** Maximum total rows `CappedList` expands inline before capping or linking out. */
export const DEFAULT_CAPPED_MAX_EXPAND = 30

/**
 * The first `cap` items, then "Show all N <noun>" (never for one hidden
 * item: with cap+1 items all show). The button toggles to "Show fewer".
 *
 *   const capped = useCapped(rows, 10)
 *   capped.shown.map(...); <ShowAllButton capped={capped} noun="fires" />
 */
export function useCapped<T>(items: readonly T[], cap: number) {
  const [expanded, setExpanded] = useState(false)
  // Set by ShowAllButton: the last rows stay until the list has closed over them.
  const [held, setHeld] = useState(false)
  const folds = items.length > cap + 1
  const shown = folds && !expanded && !held ? items.slice(0, cap) : items
  return {
    shown,
    total: items.length,
    hidden: items.length - shown.length,
    folds,
    expanded,
    toggle: () => setExpanded((v) => !v),
    hold: setHeld,
  }
}

export type Capped = ReturnType<typeof useCapped>

/**
 * The "Show all N <noun>" / "Show fewer" Button for `useCapped`. It opens and
 * closes its list (`controls`, else what stands right before the button) at the
 * speed of every other disclosure.
 */
export function ShowAllButton({
  capped,
  noun,
  controls,
  expandLabel,
  className,
}: {
  capped: Pick<Capped, "folds" | "expanded" | "total" | "toggle" | "hold">
  /** Plural ("fires"), or both forms, as `selectionNoun` takes them. */
  noun: string | NounForms
  /** The id of the list it expands. */
  controls?: string
  /** Optional override for the collapsed button label. */
  expandLabel?: string
  className?: string
}) {
  const button = useRef<HTMLButtonElement>(null)
  const slide = useRef<Animation | null>(null)
  const from = useRef<number | null>(null)
  const folded = useRef(0)
  const { expanded, hold } = capped
  const list = () =>
    controls
      ? document.getElementById(controls)
      : button.current?.previousElementSibling

  const toggle = () => {
    const el = list()
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    if (el?.animate && !still) {
      from.current = el.getBoundingClientRect().height
      if (!expanded && !slide.current) folded.current = from.current
      hold(expanded)
    }
    capped.toggle()
  }

  useIsomorphicLayoutEffect(() => {
    const el = list()
    const start = from.current
    from.current = null
    if (!el || start === null) return
    slide.current?.cancel()
    const end = expanded ? el.getBoundingClientRect().height : folded.current
    const run = el.animate(
      [
        { height: `${start}px`, overflow: "clip" },
        { height: `${end}px`, overflow: "clip" },
      ],
      { duration: DURATION.fold, easing: EASE_OUT, fill: "forwards" }
    )
    slide.current = run
    run.onfinish = () => {
      if (slide.current !== run) return
      slide.current = null
      // The rows go first, then the height is the list's own again.
      flushSync(() => hold(false))
      run.cancel()
    }
  }, [expanded])

  if (!capped.folds) return null
  return (
    <Button
      ref={button}
      variant="outline"
      size="default"
      data-disclosure-toggle=""
      aria-expanded={capped.expanded}
      aria-controls={controls}
      onClick={toggle}
      className={cn("w-fit", className)}
    >
      <ChevronDownIcon
        data-icon="inline-start"
        aria-hidden
        className={cn(
          "transition-transform duration-200 ease-out motion-reduce:transition-none",
          capped.expanded && "rotate-180"
        )}
      />
      {capped.expanded
        ? "Show fewer"
        : (expandLabel ?? `Show all ${num(capped.total)} ${listNoun(noun, capped.total)}`)}
    </Button>
  )
}

const SELF_PADDED_CLASS_RE = /(?:^|[\s:])(?:p|px|py|pt|pb|pl|pr|ps|pe)-\S+/
const FLUSH_SCROLL_CLASS_RE =
  /(?:^|[\s:])(?:surface|rounded-none|(?:p|px|py|pt|pb|pl|pr|ps|pe)-\S+)/
const FULL_WIDTH_CLASS_RE = /(?:^|[\s:])w-(?:full|screen|dvw|svw|lvw)\b/
const HEIGHT_CLASS_RE = /(?:^|[\s:])(?:max-)?h-\S+/

/**
 * A list capped at `cap` rows with a "Show all N" Button under it (bounded by
 * `maxExpand`), or a single `moreHref` LinkButton to the full list view.
 *
 *   <CappedList items={fires} cap={10} noun="fires" getKey={(f) => f.id}
 *     renderItem={(f) => <FireRow fire={f} />} />
 */
export function CappedList<T>({
  items,
  cap = 10,
  maxExpand = DEFAULT_CAPPED_MAX_EXPAND,
  total,
  moreHref,
  moreLabel,
  empty,
  noun,
  getKey,
  renderItem,
  id,
  variant = "framed",
  density = "comfortable",
  className,
  itemClassName,
  label,
  "aria-label": ariaLabel,
}: {
  items: readonly T[]
  cap?: number
  /** Ceiling for inline expansion when no `moreHref` is given (default `DEFAULT_CAPPED_MAX_EXPAND` = 30). */
  maxExpand?: number
  /** Total item count when `items` were pre-sliced upstream (defaults to `items.length`). */
  total?: number
  /** Same-origin route to the full list view; replaces inline "Show all N" expansion with a single LinkButton. */
  moreHref?: string
  /** Custom label for the `moreHref` link button. */
  moreLabel?: string
  /** Shown when `items` is empty (returns `null` when omitted). */
  empty?: React.ReactNode
  /** Plural ("fires"), or both forms, as `selectionNoun` takes them. */
  noun: string | NounForms
  getKey: (item: T, index: number) => React.Key
  renderItem: (item: T, index: number) => React.ReactNode
  id?: string
  /** `"framed"` (default) wraps the list in a surface with row dividers; `"plain"` renders an unstyled `<ul>`. */
  variant?: "framed" | "plain"
  /** Default row padding for framed items (`"comfortable"` = 16x12px, `"compact"` = 16x10px). Skipped when the rendered row supplies its own padding (`EntityRow`, `Item`, or custom `p-*`). */
  density?: "comfortable" | "compact"
  /** On the `<ul>`. */
  className?: string
  /** On each `<li>`. */
  itemClassName?: string
  /** Accessible name for the list (alias for `aria-label`). */
  label?: string
  "aria-label"?: string
}) {
  const autoId = useId()
  const listId = id ?? autoId
  const safeCap = Math.max(1, Number.isFinite(cap) ? Math.trunc(cap) : 10)
  const safeMaxExpand = Math.max(
    safeCap,
    Number.isFinite(maxExpand) ? Math.trunc(maxExpand) : DEFAULT_CAPPED_MAX_EXPAND
  )
  const resolvedTotal =
    total !== undefined && Number.isFinite(total)
      ? Math.max(items.length, Math.trunc(total))
      : items.length
  const safeMore = safeHref(moreHref)
  const expandableItems =
    items.length > safeMaxExpand ? items.slice(0, safeMaxExpand) : items
  const capped = useCapped(expandableItems, safeCap)

  if (items.length === 0) return empty ? <>{empty}</> : null

  const defaultRowPad =
    density === "compact"
      ? "px-(--surface-pad) py-2.5"
      : "px-(--surface-pad) py-3"
  const linkMode = Boolean(safeMore)
  const hasMoreLink =
    linkMode && (resolvedTotal > items.length || resolvedTotal > safeCap + 1)
  const shown = linkMode
    ? hasMoreLink
      ? items.slice(0, safeCap)
      : items
    : capped.shown
  const ceilingHit = !linkMode && resolvedTotal > safeMaxExpand
  const showCeilingNote =
    !linkMode &&
    shown.length < resolvedTotal &&
    (capped.expanded || !capped.folds)

  return (
    <div
      data-slot="capped-list"
      data-framed={variant === "framed" ? "" : undefined}
      data-density={density}
      className="grid min-w-0 gap-2"
    >
      <ul
        id={listId}
        aria-label={ariaLabel ?? label}
        className={cn(
          "min-w-0",
          variant === "framed" && "overflow-clip divide-y divide-(--row-divider) surface",
          className
        )}
      >
        {shown.map((item, i) => {
          const node = renderItem(item, i)
          const childHasOwnPadding =
            isValidElement<{ className?: unknown }>(node) &&
            typeof node.props.className === "string" &&
            SELF_PADDED_CLASS_RE.test(node.props.className)
          return (
            <li
              key={getKey(item, i)}
              className={cn(
                variant === "framed" &&
                  !childHasOwnPadding && [
                    defaultRowPad,
                    "has-[>[data-slot=entity-row]]:p-0 has-[>[data-slot=item]]:p-0",
                  ],
                itemClassName
              )}
            >
              {node}
            </li>
          )
        })}
      </ul>
      {hasMoreLink && safeMore ? (
        <LinkButton
          href={safeMore}
          variant="outline"
          className="w-fit"
        >
          {moreLabel ?? `View all ${num(resolvedTotal)} ${listNoun(noun, resolvedTotal)}`}
        </LinkButton>
      ) : !linkMode && (capped.folds || showCeilingNote) ? (
        <div className="flex flex-wrap items-center gap-3">
          <ShowAllButton
            capped={capped}
            noun={noun}
            controls={listId}
            expandLabel={
              ceilingHit
                ? `Show ${num(expandableItems.length)} of ${num(resolvedTotal)} ${listNoun(noun, resolvedTotal)}`
                : undefined
            }
          />
          {showCeilingNote ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              Showing {num(shown.length)} of {num(resolvedTotal)}{" "}
              {listNoun(noun, resolvedTotal)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * A bounded scroll area (pass a `max-h-*`, or falls back to `max-h-72`): it
 * scrolls inside, and a row cut at its edge reads as "more": no fade. Focusable and named, so keyboard
 * users can scroll it.
 *
 * It never swallows the wheel (docs/DESIGN_GUIDELINES.md › One scroller per
 * band): no `overscroll-behavior` on the page, so a box that doesn't overflow
 * (its `max-h` not reached) passes the wheel to the page, and one that does
 * hands it on at either end. `contain` (popovers and Drawers only) stops the
 * page behind from scrolling, and only while the box really overflows:
 * `overscroll-behavior: contain` on a box with nothing to scroll blocks the
 * page in Gecko and Chromium alike.
 */
export function FadeScroll({
  className,
  label,
  contain = false,
  flush,
  children,
}: {
  /** Pass a `max-h-*` (or fixed height); defaults to `max-h-72` when omitted. */
  className?: string
  /** Names the scroll region for screen readers. */
  label?: string
  /** Inside a portalled popover or Drawer only: always keep the wheel in (never on a page box). */
  contain?: boolean
  /** Edge-to-edge rows (framed `surface` or `rounded-none` popovers): skip focus-ring bleed padding. */
  flush?: boolean
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState<"none" | "top" | "bottom" | "both">("none")
  const isFlush =
    flush ??
    (typeof className === "string" && FLUSH_SCROLL_CLASS_RE.test(className))
  const hasExplicitFullWidth =
    typeof className === "string" && FULL_WIDTH_CLASS_RE.test(className)
  const hasHeightCap =
    typeof className === "string" && HEIGHT_CLASS_RE.test(className)
  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    const update = () => {
      raf = 0
      const more = el.scrollHeight - el.clientHeight > 1
      const top = more && el.scrollTop > 1
      const bottom =
        more && el.scrollTop + el.clientHeight < el.scrollHeight - 1
      setFade(top && bottom ? "both" : top ? "top" : bottom ? "bottom" : "none")
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    el.addEventListener("scroll", schedule, { passive: true })
    if (typeof ResizeObserver === "undefined")
      return () => {
        if (raf) cancelAnimationFrame(raf)
        el.removeEventListener("scroll", schedule)
      }
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    if (contentRef.current) observer.observe(contentRef.current)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      el.removeEventListener("scroll", schedule)
      observer.disconnect()
    }
  }, [])
  const scrolls = fade !== "none"
  return (
    <div
      ref={ref}
      data-fade={fade}
      data-slot="fade-scroll"
      role={scrolls && label ? "region" : undefined}
      aria-label={scrolls && label ? label : undefined}
      tabIndex={scrolls ? 0 : undefined}
      className={cn(
        "min-h-0 scroll-py-1 overflow-x-hidden overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        !hasHeightCap && "max-h-72",
        !isFlush && (hasExplicitFullWidth ? "-my-1 py-1" : "-m-1 p-1"),
        // Deterministic (it must not flicker as the data arrives):
        // `contain` is only for portalled popovers, where the wheel has no
        // page to chain to anyway, so it always applies there.
        // In a popup the cut row alone says "more below": no scrollbar, which a
        // Mac's overlay scrollbars would otherwise flash as the popup opens.
        // Wheel, trackpad and keys still scroll it.
        contain && "no-scrollbar overscroll-contain",
        className
      )}
    >
      <div ref={contentRef} className="min-w-0">
        {children}
      </div>
    </div>
  )
}
