"use client"

import {
  Children,
  isValidElement,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"
import { SearchIcon } from "lucide-react"

import { FadeScroll } from "@/components/kit/capped-list"
import { ClearButton } from "@/components/kit/search-input"
import { StatusBadge } from "@/components/kit/status-badge"
import { Tag, TAG_CLASS } from "@/components/kit/tag"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { measureFold } from "@/lib/fold"
import { listNoun, num, type NounForms } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Gap between items (`gap-1`), in px (the fold maths is in lib/fold.ts). */
const GAP = 4
/** The measuring copy holds at most this many items per line (DOM size at 100+). */
const PROBE_PER_LINE = 16
/** Maximum items rendered simultaneously inside the "+N more" popover list. */
const MAX_POPOVER_ITEMS = 100

/** Recursively extract plain searchable text from a React node when `texts` is omitted. */
function extractNodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean")
    return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node))
    return node.map(extractNodeText).filter(Boolean).join(" ")
  if (isValidElement<{ children?: React.ReactNode }>(node))
    return extractNodeText(node.props.children)
  return ""
}

/**
 * THE chip / badge list (docs/DESIGN_GUIDELINES.md §6): items wrap to at most
 * `lines` lines (default 2), then one "+N more" control whose popover lists
 * **all** of them (searchable past `searchAt`, default 20). An item is whole
 * or folded, never cut: with no room for the first, the control says "3 tags".
 * 100 chips never grow a row or a field past two lines.
 *
 * The control looks like what it folds, so a reader can tell text from
 * actions at a glance. Over labels (Tag, StatusBadge) it is a label: it
 * paints like a tag and opens on hover (and on click, tap or Enter). Over
 * links and buttons (EntityChip) it is an outline button that opens on click.
 * The list works this out from its items; there is nothing to pass.
 *
 * Children are the items (keyed elements; serialisable, so a Server
 * Component can render it). `texts` (same order) feeds the popover search.
 * It measures a hidden copy of the full list, so the visible one never
 * flickers. A server-rendered list is folded before its first paint by the
 * root layout's inline script (`foldBeforePaintScript`, lib/fold.ts), which
 * measures the same way; without that script it is clipped to `lines` lines
 * until React measures it.
 *
 *   <OverflowList noun="tags" texts={tags.map((t) => t.name)}>
 *     {tags.map((t) => (
 *       <Tag key={t.id}>{t.name}</Tag>
 *     ))}
 *   </OverflowList>
 *
 * In a table cell pass `lines={1}` to keep the row one line tall.
 */
export function OverflowList({
  children,
  texts,
  noun = "items",
  lines = 2,
  max,
  searchAt = 20,
  itemHeight,
  empty,
  className,
  "aria-label": ariaLabel,
}: {
  /** The items: one keyed element each. */
  children: React.ReactNode
  /** Each item's text, in order, for the popover search. */
  texts?: readonly string[]
  /** For the button's name and the popover title: plural ("tags"), or both
   *  forms (`{ one: "policy", other: "policies" }`), so that one alone that
   *  has no room reads "1 policy". */
  noun?: string | NounForms
  /** Lines before folding (1 in table cells, 2 elsewhere). */
  lines?: number
  /** A hard cap on visible items as well (never folds just one: with max+1 all show). */
  max?: number
  /** The popover gets a search box past this many items. */
  searchAt?: number
  /** One line's height in px. Left out, it is read from the items: a tag or badge is as high
   *  as its place makes it (`--tag-h`), a chip or button 24. */
  itemHeight?: number
  /** Shown when there are no items. */
  empty?: React.ReactNode
  className?: string
  "aria-label"?: string
}) {
  const items = Children.toArray(children)
  const n = items.length
  const cap = max !== undefined && n > max + 1 ? max : n
  const probeLimit = Math.min(cap, PROBE_PER_LINE * lines)
  const probed = items.slice(0, probeLimit)
  // Re-measure when the item count or probed slice changes (bounded so 1,000+
  // items never allocate a full concatenated signature string on every render).
  const signature =
    `${n}:` +
    probed.map((item) => (isValidElement(item) ? item.key : "")).join("|") +
    (texts ? `#${texts.slice(0, probeLimit).join("|")}` : "")
  const [fit, setFit] = useState(probeLimit)
  const [measured, setMeasured] = useState(false)
  // Whether the items are things to click (links, buttons) or to read.
  const [clickable, setClickable] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLUListElement>(null)

  useIsomorphicLayoutEffect(() => {
    const host = wrap.current
    const list = probe.current
    if (!host || !list) return
    let lastWidth = Number.NaN
    const measure = () => {
      const rectWidth = host.getBoundingClientRect().width
      if (rectWidth <= 0) return
      const width = rectWidth - 1
      if (Math.abs(width - lastWidth) < 1) return
      lastWidth = width
      const fold = measureFold(host, list, lines, cap, n)
      setClickable(fold.clickable)
      setFit(fold.fit)
      setMeasured(true)
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    // Re-fold in the same frame the width changed (ResizeObserver runs after
    // layout, before paint): while a sidebar animates, the list never paints
    // a frame with the old fold at the new width.
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(host)
    return () => observer.disconnect()
  }, [signature, lines, cap, n])

  if (!n) return empty ? <>{empty}</> : null
  const first = items[0]
  // A label's height is its place's (`--tag-h`: 21px in rows, 24 beside
  // titles and in details), so the list is as high before it is measured.
  const sizedByPlace =
    itemHeight === undefined &&
    isValidElement(first) &&
    (first.type === Tag ||
      first.type === Badge ||
      first.type === StatusBadge) &&
    (first.props as { size?: string }).size !== "regular"
  const lineHeight = sizedByPlace ? "var(--tag-h)" : `${itemHeight ?? 24}px`
  const visibleFit = Math.min(fit, probeLimit)
  const rest = n - visibleFit
  // "+N more" shares its line's height: 28px items (filter chips) get `sm`.
  const moreSize = (itemHeight ?? 24) >= 28 ? "sm" : "xs"
  const kind = clickable ? "button" : "label"
  const clip = `calc(${lines} * ${lineHeight} + ${(lines - 1) * GAP}px)`
  return (
    <div
      ref={wrap}
      data-slot="overflow-wrap"
      // For the first-paint script (lib/fold.ts): what to measure with, and
      // `data-folded` once either it or this component has folded the list.
      data-fold-lines={lines}
      data-fold-cap={cap}
      data-fold-n={n}
      data-fold-noun={listNoun(noun, n)}
      data-folded={measured ? "" : undefined}
      suppressHydrationWarning
      className={cn("relative w-full min-w-0", className)}
    >
      {/* The measuring copy: every item plus the widest button, invisible.
          The zero-height clip keeps it out of any ancestor's scroll size
          (an overflow-hidden card could otherwise be scrolled onto it). */}
      <div
        aria-hidden
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <ul
          ref={probe}
          data-fold-probe
          inert
          className="flex flex-wrap items-center gap-1"
        >
          {probed.map((item, i) => (
            <li key={i} className="flex min-w-0">
              {item}
            </li>
          ))}
          {/* Both shapes of the widest control, last: the label, the button. */}
          <li className="flex">
            <MoreControl kind="label" count={n} size={moreSize} />
          </li>
          <li className="flex">
            <MoreControl kind="button" count={n} size={moreSize} />
          </li>
        </ul>
      </div>
      <ul
        data-slot="overflow-list"
        data-lines={lines}
        aria-label={ariaLabel ?? listNoun(noun)}
        // The first-paint script folds this list before React is here.
        suppressHydrationWarning
        // One line (a table cell) never wraps once measured: if the cell
        // narrows faster than the fold catches up, the last chip is cut at
        // the edge for that frame; the row never grows.
        className={cn(
          "flex min-w-0 items-center gap-1",
          measured && lines === 1 ? "flex-nowrap" : "flex-wrap",
          clickable && lines > 1 && "pointer-coarse:gap-y-4"
        )}
        style={
          !measured
            ? { maxHeight: clip, overflow: "clip" }
            : lines === 1
              ? // The clip stands 3px outside the chips, or it would cut their
                // focus ring (a clip margin needs both axes clipped).
                { overflowX: "clip", marginInline: -3, paddingInline: 3 }
              : undefined
        }
      >
        {items.slice(0, visibleFit).map((item, i) => (
          <li
            key={i}
            suppressHydrationWarning
            className={cn(
              "flex max-w-full min-w-0",
              measured && lines === 1 && "shrink-0"
            )}
          >
            {item}
          </li>
        ))}
        {rest > 0 ? (
          <li
            data-fold-more={measured ? undefined : "real"}
            suppressHydrationWarning
            className="flex shrink-0"
          >
            <AllPopover
              kind={kind}
              size={moreSize}
              items={items}
              texts={texts}
              noun={noun}
              rest={rest}
              summary={visibleFit === 0}
              searchAt={searchAt}
            />
          </li>
        ) : null}
        {/* Until measured, when nothing is folded yet: both shapes of the
            control, hidden, for the first-paint script to show and label.
            They take no focus and open nothing; the real one replaces them. */}
        {!measured && rest === 0
          ? (["label", "button"] as const).map((shape) => (
              <li
                key={shape}
                data-fold-more={shape}
                suppressHydrationWarning
                style={{ display: "none" }}
                className="flex shrink-0"
              >
                <MoreControl
                  kind={shape}
                  count={n}
                  size={moreSize}
                  tabIndex={-1}
                />
              </li>
            ))
          : null}
      </ul>
      <span data-fold-end hidden />
    </div>
  )
}

/**
 * The fold control. `label`: a tag that says more when pointed at, so it wears
 * the same bordered pill as the tags beside it with no lit hover fill (keyboard
 * and touch still reach it). `button`: an outline button.
 */
function MoreControl({
  kind,
  count,
  size,
  children,
  className,
  ...props
}: {
  kind: "label" | "button"
  count: number
  size: "xs" | "sm"
} & React.ComponentProps<"button">) {
  const text = children ?? `+${num(count)} more`
  if (kind === "label")
    return (
      <button
        type="button"
        {...props}
        data-slot="tag"
        data-overflow-more="label"
        // The first-paint script may have set this text before React.
        suppressHydrationWarning
        className={cn(
          TAG_CLASS,
          "touch-hit relative cursor-default border border-pill-line bg-pill bg-clip-border text-foreground tabular-nums outline-hidden focus-visible:ring-2 focus-visible:ring-halo",
          className
        )}
      >
        {text}
      </button>
    )
  return (
    <Button
      variant="outline"
      size={size}
      data-overflow-more="button"
      suppressHydrationWarning
      // The chip's outline, fill, and horizontal padding, so a fold button and the chips beside it match.
      className={cn(
        "shrink-0 border-action-line bg-chip tabular-nums",
        size === "xs" && "px-1.5",
        className
      )}
      {...props}
    >
      {text}
    </Button>
  )
}

function AllPopover({
  items,
  texts,
  noun,
  rest,
  summary = false,
  searchAt,
  size,
  kind,
}: {
  kind: "label" | "button"
  size: "xs" | "sm"
  items: React.ReactNode[]
  texts?: readonly string[]
  noun: string | NounForms
  rest: number
  /** No item fits beside the button: it reads "50 tags" instead of "+50 more". */
  summary?: boolean
  searchAt: number
}) {
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const id = useId()
  const extractedTexts = useMemo(
    () => (!texts && items.length > searchAt ? items.map(extractNodeText) : undefined),
    [texts, items, searchAt]
  )
  const searchTexts = texts ?? extractedTexts
  const hasSearchText =
    Boolean(texts) ||
    Boolean(searchTexts?.some((text) => text.trim().length > 0))
  const counted = `${num(items.length)} ${listNoun(noun, items.length)}`
  const searchable = items.length > searchAt && hasSearchText
  const q = deferredQuery.trim().toLowerCase()
  const shown = useMemo(() => {
    const out: Array<readonly [React.ReactNode, number]> = []
    for (let i = 0; i < items.length; i++) {
      if (
        !q ||
        !searchTexts ||
        (searchTexts[i] ?? "").toLowerCase().includes(q)
      ) {
        out.push([items[i], i] as const)
      }
    }
    return out
  }, [items, searchTexts, q])
  const truncated = shown.length > MAX_POPOVER_ITEMS
  const visible = truncated ? shown.slice(0, MAX_POPOVER_ITEMS) : shown
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) setQuery("")
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setQuery("")
      }}
    >
      <PopoverTrigger
        // A label is read, not pressed: pointing at it is enough to see the rest.
        openOnHover={kind === "label"}
        delay={250}
        closeDelay={180}
        render={
          <MoreControl
            kind={kind}
            count={rest}
            size={size}
            aria-label={
              summary
                ? `Show all ${counted}`
                : `Show all ${counted} (${num(rest)} more)`
            }
          >
            {summary ? counted : undefined}
          </MoreControl>
        }
      />
      <PopoverContent
        align="start"
        // Sized to its chips, capped: two labels make a two-label popup. A
        // searchable one keeps one width so typing doesn't resize it.
        collisionPadding={16}
        className={cn(
          "max-w-[min(24rem,calc(100vw-2rem))] gap-1.5 p-2",
          searchable ? "w-[min(24rem,calc(100vw-2rem))]" : "w-fit"
        )}
      >
        <div
          data-slot="overflow-popover-header"
          className="-mx-2 flex flex-col gap-1.5 border-b border-border px-2 pb-1.5"
        >
          <p
            id={`${id}-title`}
            className="text-xs leading-4 text-muted-foreground tabular-nums"
          >
            All {counted}
          </p>
          {searchable ? (
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                ref={searchInputRef}
                type="text"
                autoComplete="off"
                spellCheck={false}
                aria-label={`Search ${listNoun(noun)}`}
                placeholder={`Search ${listNoun(noun)}...`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={cn(
                  "h-8 pl-8 shadow-none max-sm:text-base pointer-coarse:h-10 pointer-coarse:text-base",
                  query ? "pr-8 pointer-coarse:pr-10" : "pr-2.5"
                )}
              />
              <ClearButton
                aria-label="Clear search"
                aria-hidden={!query || undefined}
                tabIndex={query ? 0 : -1}
                onClick={() => {
                  if (!query) return
                  setQuery("")
                  searchInputRef.current?.focus()
                }}
                className={cn(
                  "absolute top-1/2 right-1 -translate-y-1/2 pointer-coarse:right-1.5 pointer-coarse:size-7",
                  query
                    ? "scale-100 opacity-100"
                    : "pointer-events-none scale-75 opacity-0"
                )}
              />
            </div>
          ) : null}
        </div>
        {/* Over the popup's own padding: a chip is cut at its edge. */}
        <FadeScroll
          contain
          className={cn(
            "-mx-2 -mt-1.5 max-h-73 rounded-none px-2 pt-1.5",
            truncated ? "-mb-1.5 pb-1.5" : "-mb-2 pb-2"
          )}
          label={`All ${listNoun(noun)}`}
        >
          {visible.length ? (
            // One item per row: long names read in full width,
            // no ragged two-per-line wrap.
            <ul
              aria-labelledby={`${id}-title`}
              className={cn(
                "flex flex-col items-start gap-1",
                kind === "button" && "pointer-coarse:gap-4"
              )}
            >
              {visible.map(([item, i]) => (
                <li key={i} className="flex max-w-full min-w-0">
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-5 text-center text-sm leading-5 text-muted-foreground">
              No {listNoun(noun)} match
            </p>
          )}
        </FadeScroll>
        {truncated ? (
          <p
            data-slot="overflow-popover-truncated"
            className="-mx-2 border-t border-border px-2 pt-1.5 text-xs text-muted-foreground tabular-nums"
          >
            Showing first {num(MAX_POPOVER_ITEMS)} of {num(shown.length)}{" "}
            {searchable ? "matching — refine search to narrow" : listNoun(noun)}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
