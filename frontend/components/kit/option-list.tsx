"use client"

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import {
  filterTriggerClass,
  type FilterFieldState,
} from "@/components/kit/filter-context"
import { useFormPopoverLayout } from "@/components/kit/form-bar"
import { ClearButton } from "@/components/kit/search-input"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { WidgetScroll } from "@/components/ui/scroll-area"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { inSentence, num } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * The kit's one searchable listbox: the trigger, the popup, the search box,
 * the option rows and the keyboard, shared by `SelectField` (its popup form)
 * and `MultiSelect`. Not a public component: use those two.
 *
 * - Keyboard: ArrowDown on the trigger opens; ArrowUp/ArrowDown move from the
 * lit row and Enter picks it (`optionListKeys`); Escape and Tab close and
 * focus returns to the trigger (Base UI Popover).
 * - Width: in a `FilterField` the list fits its longest option, never
 * narrower than its pill or the words in its search box, 352px at most.
 * As a form field the caller gives its width (`formWidth`). `holdWidth`
 * keeps the list from shrinking while it stays open (picks, typing); with its
 * pill it grows and shrinks.
 * - Search shows past `searchAt` options (the caller decides); more than 8
 * rows reserve the scrollbar's gutter so counts are never covered.
 * - A rule (`separator`) between groups; a row whose count is 0 is greyed
 * and disabled unless picked.
 */

export type OptionItem<O> = {
  option: O
  text: string
  search: string
  /** Bumped at every option that has `separator`. */
  group: number
}

/** Options with their plain text and group, filtered by the query. */
export function useOptionItems<O extends { separator?: boolean }>(
  options: readonly O[],
  textOf: (option: O) => string,
  q: string
): OptionItem<O>[] {
  const indexed = useMemo(() => {
    let group = 0
    return options.map((option, i) => {
      if (i > 0 && option.separator) group++
      const text = textOf(option)
      return { option, text, search: text.toLowerCase(), group }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options])
  return useMemo(
    () => (q ? indexed.filter((item) => item.search.includes(q)) : indexed),
    [indexed, q]
  )
}

/**
 * How wide a popup is by what is in it. The part of its width that comes from
 * the button over it does not count: held, that part would stay when the
 * button gets narrower again.
 */
export function ownWidth(popup: HTMLElement | null) {
  if (!popup) return 0
  popup.style.setProperty("--anchor-width", "0px")
  const width = popup.offsetWidth
  popup.style.removeProperty("--anchor-width")
  return width
}

export function useOptionList({ holdWidth = false } = {}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [minWidth, setMinWidth] = useState<number | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  /** Keep the open list at least as wide as its options need now. */
  const hold = () => {
    if (!holdWidth) return
    const width = ownWidth(popupRef.current)
    if (width > 0)
      setMinWidth((prev) => (prev !== null && prev >= width ? prev : width))
  }
  useEffect(() => {
    if (!open || !holdWidth) return
    const raf = window.requestAnimationFrame(() => {
      const width = ownWidth(popupRef.current)
      if (width > 0)
        setMinWidth((prev) => (prev !== null && prev >= width ? prev : width))
    })
    return () => window.cancelAnimationFrame(raf)
  }, [open, holdWidth])
  return {
    open,
    setOpen,
    query,
    setQuery,
    q: query.trim().toLowerCase(),
    minWidth,
    setMinWidth,
    popupRef,
    searchRef,
    listId,
    hold,
  }
}

export type OptionListState = ReturnType<typeof useOptionList>

const TRIGGER =
  "touch-hit relative flex w-fit cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-input bg-control bg-clip-border py-0 pr-2 pl-2.5 text-sm whitespace-nowrap shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-expanded:text-foreground aria-invalid:border-danger-line not-disabled:not-data-disabled:not-aria-disabled:hover:bg-control-hover not-disabled:not-data-disabled:not-aria-disabled:aria-expanded:bg-control-hover data-[size=sm]:[&_svg:not([class*='size-'])]:size-3.5"

// 4px to the rows, as in menus: 2 of its own and the list's gap.
const RULE = <li role="separator" className="-mx-1 my-0.5 h-px bg-border" />

const ReserveTickContext = createContext<boolean>(true)

/**
 * The search over a list in a popup, and the line that parts it from the
 * options. Frameless: the popup is its frame, and it has the cursor while that is
 * open. The popup is never narrower than its words.
 */
export function OptionSearch({
  inputRef,
  words,
  "aria-label": ariaLabel,
  listId,
  query,
  onQuery,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  /** "Search groups...": its placeholder. */
  words: string
  "aria-label": string
  listId: string
  query: string
  onQuery: (query: string) => void
}) {
  return (
    <div
      data-slot="select-header"
      className="-mx-1 -mt-1 flex flex-col border-b border-border p-1"
    >
      {/* An input has no width of its own: this keeps room for its words. */}
      <span
        aria-hidden
        data-slot="select-search-room"
        className="invisible h-0 overflow-hidden pr-2.5 pl-8 text-sm whitespace-nowrap max-sm:text-base pointer-coarse:text-base"
      >
        {words}
      </span>
      <div className="relative">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-[9px] size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          ref={inputRef}
          // eslint-disable-next-line no-restricted-syntax -- the list's own filter
          type="search"
          // No intrinsic width: the list is sized by its options, not by the
          // browser's default 20-character input.
          size={1}
          autoComplete="off"
          spellCheck={false}
          aria-label={ariaLabel}
          aria-controls={listId}
          placeholder={words}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          className={cn(
            "h-8 border-0 bg-transparent pl-8 text-sm text-ellipsis shadow-none focus-visible:ring-0 max-sm:text-base pointer-coarse:h-10 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden",
            query ? "pr-8 pointer-coarse:pr-10" : "pr-2.5"
          )}
        />
        <ClearButton
          aria-label="Clear search"
          aria-hidden={!query || undefined}
          tabIndex={query ? 0 : -1}
          onClick={() => {
            if (!query) return
            onQuery("")
            inputRef.current?.focus()
          }}
          className={cn(
            "absolute top-1/2 right-1 -translate-y-1/2 pointer-coarse:right-1.5 pointer-coarse:size-7",
            query
              ? "scale-100 opacity-100"
              : "pointer-events-none scale-75 opacity-0"
          )}
        />
      </div>
    </div>
  )
}

/**
 * A pill at the right end of its card or page: its list lines up with the
 * pill's right edge, or it would reach past the page's.
 */
function endsItsRow(pill: HTMLElement | null | undefined) {
  const home = pill?.closest(
    '[data-slot="card"], [data-slot="card-list"], [data-slot="page"]'
  )
  if (!pill || !home) return false
  const box = pill.getBoundingClientRect()
  const edge = home.getBoundingClientRect()
  // 24px: the page's own margin, the widest there is.
  return edge.right - box.right <= 24 && box.left - edge.left > 24
}

export function OptionList({
  list,
  field,
  disabled,
  id,
  labelledBy,
  "aria-label": ariaLabel,
  describedBy,
  invalid,
  size,
  active,
  translate,
  triggerClassName,
  icon,
  iconLit,
  children,
  formWidth,
  popupClassName,
  search,
  noun,
  listLabel = noun,
  searchPlaceholder = `Search ${noun}...`,
  multiselectable,
  reserveTick = true,
  summary,
  count,
  empty,
  rows,
}: {
  list: OptionListState
  field: FilterFieldState | null
  disabled?: boolean
  id?: string
  labelledBy?: string
  "aria-label"?: string
  describedBy?: string
  invalid?: boolean
  size?: string
  /** `data-active` on the trigger. */
  active?: boolean
  /** `translate` attribute on the trigger (e.g. `"no"` for mono identifiers). */
  translate?: "yes" | "no"
  /** The caller's trigger classes (before the filter pill's). */
  triggerClassName?: Parameters<typeof cn>[number]
  icon?: React.ReactNode
  /** The icon at full strength (a value is set, the list is open...). */
  iconLit?: boolean
  /** What the trigger shows. */
  children: React.ReactNode
  /** The popup's width outside a `FilterField`. */
  formWidth: string
  popupClassName?: string
  search: boolean
  /** Plural noun for the search box and the list's name ("projects"). */
  noun: string
  listLabel?: string
  searchPlaceholder?: string
  multiselectable?: boolean
  /** Keep the trailing tick column reserved on unselected `mark="tick"` rows (default `true`). */
  reserveTick?: boolean
  /** The value as text: in an active filter it names the trigger. */
  summary: string
  /** Rows shown: past 8 the scrollbar's gutter is kept. */
  count: number
  /** Nothing matches the query. */
  empty: boolean
  rows: React.ReactNode
}) {
  const {
    open,
    setOpen,
    query,
    setQuery,
    minWidth,
    setMinWidth,
    popupRef,
    searchRef,
    listId,
    hold,
  } = list
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { collisionPadding, syncOnOpen, finalFocus } = useFormPopoverLayout({
    open,
    onAutoClose: () => setOpen(false),
    triggerRef,
    anchorRef: field?.anchorRef,
  })
  const [align, setAlign] = useState<"start" | "end">("start")
  const place = () => {
    syncOnOpen()
    setAlign(endsItsRow(field?.anchorRef?.current) ? "end" : "start")
  }
  const fieldLabel = field?.label ? inSentence(field.label) : undefined
  const explicitNoun = noun && noun !== "options" ? noun : undefined
  const named = Boolean(field?.active && summary)

  const searchWords =
    fieldLabel && !explicitNoun ? `Search ${fieldLabel}...` : searchPlaceholder
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled) return
        if (next) place()
        setOpen(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setQuery("")
          setMinWidth(null)
        }
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        id={id}
        disabled={disabled}
        aria-labelledby={named ? undefined : labelledBy}
        aria-label={named ? `${field!.label}: ${summary}` : ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        aria-haspopup="listbox"
        data-slot="select-trigger"
        data-size={size}
        data-active={active ? "true" : undefined}
        translate={translate}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open && !disabled) {
            event.preventDefault()
            place()
            setOpen(true)
          }
        }}
        className={cn(
          "group/select-trigger",
          TRIGGER,
          triggerClassName,
          filterTriggerClass(field)
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {icon ? (
            <span
              className={cn(
                "inline-flex shrink-0 [&>svg]:size-3.5",
                !field &&
                  cn(
                    "text-muted-foreground transition-colors duration-150",
                    !disabled && "group-hover/select-trigger:text-foreground",
                    (iconLit || open) && "text-foreground"
                  )
              )}
              aria-hidden
            >
              {icon}
            </span>
          ) : null}
          {children}
        </span>
        {/* Last child: a FilterField with its own × hides it. */}
        <ChevronDownIcon
          className={cn(
            "pointer-events-none size-4 shrink-0 duration-150 ease-out group-data-[size=sm]/select-trigger:size-3.5",
            field
              ? "transition-[rotate]"
              : cn(
                  "text-muted-foreground transition-[color,rotate]",
                  !disabled && "group-hover/select-trigger:text-foreground",
                  open && "text-foreground"
                ),
            open && "rotate-180"
          )}
          aria-hidden
        />
      </PopoverTrigger>
      <PopoverContent
        ref={popupRef}
        anchor={field?.anchorRef}
        align={align}
        sideOffset={6}
        collisionPadding={collisionPadding}
        finalFocus={finalFocus}
        data-slot="select-content"
        initialFocus={
          search
            ? searchRef
            : () =>
                popupRef.current?.querySelector<HTMLElement>(
                  'button[role="option"][aria-selected="true"]:not([disabled]), button[role="option"]:not([disabled])'
                ) ?? true
        }
        style={
          minWidth
            ? {
                minWidth: `max(var(--anchor-width), ${minWidth}px)`,
              }
            : undefined
        }
        className={cn(
          "gap-1 p-1",
          field
            ? cn(
                "w-max max-w-[min(22rem,calc(100vw-2rem))] min-w-(--anchor-width)"
              )
            : formWidth,
          popupClassName
        )}
        onKeyDown={optionListKeys}
      >
        {search ? (
          <OptionSearch
            inputRef={searchRef}
            words={searchWords}
            aria-label={`Search ${explicitNoun ?? fieldLabel ?? noun}`}
            listId={listId}
            query={query}
            onQuery={(next) => {
              hold()
              setQuery(next)
            }}
          />
        ) : null}
        <WidgetScroll scrollable={count > 8}>
          <OptionListbox
            id={listId}
            query={search ? query : undefined}
            aria-multiselectable={multiselectable || undefined}
            aria-labelledby={labelledBy}
            aria-label={
              labelledBy ? undefined : (ariaLabel ?? field?.label ?? listLabel)
            }
          >
            <ReserveTickContext value={reserveTick}>{rows}</ReserveTickContext>
          </OptionListbox>
          {empty ? (
            <p className="px-3 py-5 text-center text-sm leading-5 text-muted-foreground">
              No matches
            </p>
          ) : null}
        </WidgetScroll>
      </PopoverContent>
    </Popover>
  )
}

const OPTION = 'button[role="option"]:not([disabled])'

/**
 * Lights this row of the list and no other (`data-lit`), and names it to a
 * screen reader while the cursor is in the search box.
 */
function light(list: Element | null, row: Element | null | undefined) {
  if (!list) return
  for (const old of list.querySelectorAll("[data-lit]"))
    if (old !== row) old.removeAttribute("data-lit")
  row?.setAttribute("data-lit", "")
  if (!list.id) return
  const search = document.querySelector(`input[aria-controls="${list.id}"]`)
  if (row) search?.setAttribute("aria-activedescendant", row.id)
  else search?.removeAttribute("aria-activedescendant")
}

/** The cursor is in this list's search box. */
const inSearchOf = (list: Element | null) =>
  document.activeElement?.getAttribute("aria-controls") === list?.id

/**
 * The `<ul>` of `OptionRow`s. With a search box above it (`query`), a row is
 * lit from the start: the first, and the first match at every letter.
 */
export function OptionListbox({
  query,
  ...props
}: Omit<React.ComponentProps<"ul">, "role" | "className"> & {
  /** What the search box holds; none without a search box. */
  query?: string
}) {
  const ref = useRef<HTMLUListElement>(null)
  useIsomorphicLayoutEffect(() => {
    if (query === undefined) return
    const first = ref.current?.querySelector(OPTION)
    light(ref.current, first)
    // Typing on after the arrows scrolled the list. Not as it opens: the
    // popup has no place yet, and the page would scroll.
    if (inSearchOf(ref.current)) first?.scrollIntoView?.({ block: "nearest" })
  }, [query])
  // The lit row can go or be disabled under the cursor (new counts).
  useIsomorphicLayoutEffect(() => {
    const list = ref.current
    if (!list || !inSearchOf(list)) return
    if (!list.querySelector(`${OPTION}[data-lit]`))
      light(list, list.querySelector(OPTION))
  })
  return <ul ref={ref} role="listbox" className="grid gap-0.5" {...props} />
}

/**
 * The keys of a popup list (search + options), on the popup's root.
 * ArrowUp / ArrowDown go on from the lit row, whoever lit it, over the
 * enabled options, and Enter picks it. Under a search box the cursor stays in
 * the box, so typing goes on, Home / End are the text's, and the arrows go
 * round at the ends, as in `SearchSelect` and the command palette. Without
 * one the focus moves along the rows and stops at the ends, Home / End jump,
 * and Space picks too. Escape and Tab are Base UI Popover's.
 */
export function optionListKeys(event: React.KeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing) return
  const popup = event.currentTarget
  const target = event.target as HTMLElement
  const list = popup.querySelector('[role="listbox"]')
  if (!list) return
  const all = Array.from(list.querySelectorAll<HTMLElement>(OPTION))
  const search = popup.querySelector<HTMLInputElement>('input[type="search"]')
  const lit = all.findIndex((row) => row.hasAttribute("data-lit"))
  const at =
    lit === -1 ? all.indexOf(document.activeElement as HTMLElement) : lit
  if (event.key === "Enter") {
    // A focused button (a row, the search's cross) presses itself.
    if (target.closest("button")) return
    event.preventDefault()
    all[at]?.click()
    return
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
  const jump = event.key === "Home" || event.key === "End"
  if (jump && search && !list.contains(target)) return
  if (!all.length) return
  event.preventDefault()
  const last = all.length - 1
  const step =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? last
        : event.key === "ArrowDown"
          ? at + 1
          : at - 1
  if (search) {
    const next = all[step > last ? 0 : step < 0 ? last : step]
    search.focus()
    light(list, next)
    next.scrollIntoView?.({ block: "nearest" })
  } else {
    const next = all[Math.min(last, Math.max(0, step))]
    light(list, next)
    next.focus()
  }
}

/** Rows with a rule wherever the group changes. */
export function OptionRows<O>({
  items,
  render,
  reserveTick,
}: {
  items: OptionItem<O>[]
  render: (item: OptionItem<O>) => React.ReactNode
  /** Override whether unselected `mark="tick"` rows reserve the trailing tick column. */
  reserveTick?: boolean
}) {
  const rendered = items.map((item, index) => (
    <Fragment key={(item.option as { value: string }).value}>
      {index > 0 && item.group !== items[index - 1].group ? RULE : null}
      {render(item)}
    </Fragment>
  ))
  if (reserveTick === undefined) return rendered
  return <ReserveTickContext value={reserveTick}>{rendered}</ReserveTickContext>
}

let lastOptionPointer = { x: -1, y: -1 }

/**
 * One option: a checkbox (`mark="box"`, several picks) or a trailing tick
 * (`mark="tick"`, one pick), the label, and a muted count or hint at the end.
 * The tick keeps its place while a selection is active (`reserveTick`), so
 * every hint ends in one column; when nothing is selected and `reserveTick`
 * is `false`, counts sit flush-right with no empty gutter.
 *
 * One row is lit (`data-lit`), the one Enter picks: the last that the keyboard
 * or a moving mouse went to, or after a letter in the search box the first match.
 */
export function OptionRow({
  selected,
  disabled,
  onSelect,
  label,
  "aria-label": ariaLabel,
  "data-default": dataDefault,
  mark,
  hint,
  mono,
  quiet,
  reserveTick,
}: {
  selected: boolean
  disabled?: boolean
  onSelect: () => void
  label: React.ReactNode
  "aria-label"?: string
  "data-default"?: string
  mark: "box" | "tick"
  /** A count (formatted) or a short note. */
  hint?: React.ReactNode
  mono?: boolean
  /** The "no pick" row ("Any"): muted, its tick's place always kept. */
  quiet?: boolean
  /** Reserve the trailing tick gutter when unselected (defaults to context or `true`). */
  reserveTick?: boolean
}) {
  const id = useId()
  const tick = mark === "tick"
  const inheritedReserveTick = useContext(ReserveTickContext)
  const shouldReserveTick = reserveTick ?? inheritedReserveTick
  const showTickSlot = tick && (selected || quiet || shouldReserveTick)
  return (
    <li role="presentation">
      <button
        type="button"
        role="option"
        id={id}
        tabIndex={-1}
        aria-selected={selected}
        aria-label={ariaLabel}
        data-default={dataDefault}
        translate={mono ? "no" : undefined}
        disabled={disabled}
        onClick={onSelect}
        onMouseDown={(event) => {
          // The cursor stays in the search, so typing goes on after a pick.
          if (inSearchOf(event.currentTarget.closest('[role="listbox"]')))
            event.preventDefault()
        }}
        onPointerMove={(event) => {
          if (disabled || event.pointerType === "touch") return
          // A resting mouse: the list moved under it.
          if (
            event.clientX === lastOptionPointer.x &&
            event.clientY === lastOptionPointer.y
          )
            return
          lastOptionPointer = { x: event.clientX, y: event.clientY }
          const row = event.currentTarget
          const list = row.closest('[role="listbox"]')
          light(list, row)
          const active = document.activeElement
          if (
            active !== row &&
            active?.getAttribute("role") === "option" &&
            list?.contains(active)
          )
            row.focus({ preventScroll: true })
        }}
        onFocus={(event) => {
          // A short list opened by a click has the focus and no light.
          const row = event.currentTarget
          const list = row.closest('[role="listbox"]')
          if (
            row.matches(":focus-visible") ||
            list?.querySelector("[data-lit]")
          )
            light(list, row)
        }}
        className={cn(
          "group/option flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm leading-5 outline-hidden select-none disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) not-disabled:data-lit:bg-accent not-disabled:data-lit:text-accent-foreground",
          quiet && "text-muted-foreground",
          mono && "font-mono text-xs leading-5",
          selected && "text-accent-foreground"
        )}
      >
        {tick ? null : (
          <span
            data-slot="option-checkbox"
            data-checked={selected ? "true" : undefined}
            aria-hidden
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded-(--radius-checkbox) border border-box-line bg-control transition-[color,background-color,border-color] duration-150 ease-out",
              selected
                ? "border-transparent bg-primary text-primary-foreground"
                : "group-disabled/option:bg-transparent"
            )}
          >
            <CheckIcon
              className={cn(
                "size-3.5 transition-[scale,opacity] duration-150 ease-out",
                selected ? "scale-100 opacity-100" : "scale-50 opacity-0"
              )}
            />
          </span>
        )}
        <span className="flex min-w-0 flex-1 items-center overflow-hidden">
          {typeof label === "string" || typeof label === "number" ? (
            <CutText>{label}</CutText>
          ) : (
            label
          )}
        </span>
        {hint !== undefined || (tick && (selected || quiet)) ? (
          // `pl-3`: in a list as wide as its longest option, the hint still
          // stands clear of the label.
          <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3">
            {hint !== undefined ? (
              <span className="font-sans text-xs leading-4 text-muted-foreground tabular-nums group-not-disabled/option:group-data-lit/option:text-accent-foreground">
                {typeof hint === "number" ? num(hint) : hint}
              </span>
            ) : null}
            {showTickSlot ? (
              <span className="flex size-3.5 shrink-0" aria-hidden>
                {selected ? (
                  <CheckIcon
                    className={cn("size-3.5", quiet && "text-foreground")}
                  />
                ) : null}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </li>
  )
}
