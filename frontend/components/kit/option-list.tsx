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
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * The kit's one searchable listbox: the trigger, the popup, the search box,
 * the option rows and the keyboard, shared by `SelectField` (its popup form)
 * and `MultiSelect`. Not a public component: use those two.
 *
 * - Keyboard: ArrowDown on the trigger opens; in the list ArrowUp/ArrowDown
 * move, Home/End jump, ArrowUp past the first row goes back to the search
 * box; Enter/Space pick; Escape and Tab close and focus returns to the
 * trigger (Base UI Popover).
 * - Width: in a `FilterField` the list fits its longest option, never
 * narrower than its pill, 208px at least with a search box, 352px at most.
 * As a form field the caller gives its width (`formWidth`). `holdWidth`
 * keeps the list from shrinking while it stays open (picks, typing).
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

export function useOptionList({ holdWidth = false } = {}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [minWidth, setMinWidth] = useState<number | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  /** Keep the open list at least as wide as it is now. */
  const hold = () => {
    if (!holdWidth) return
    const width = popupRef.current?.offsetWidth ?? 0
    if (width > 0)
      setMinWidth((prev) => (prev !== null && prev >= width ? prev : width))
  }
  useEffect(() => {
    if (!open || !holdWidth) return
    const raf = window.requestAnimationFrame(() => {
      const width = popupRef.current?.offsetWidth ?? 0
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
  "touch-hit relative flex w-fit cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-input bg-control bg-clip-padding py-0 pr-2 pl-2.5 text-sm whitespace-nowrap shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-expanded:text-foreground aria-invalid:border-danger-line not-disabled:not-data-disabled:not-aria-disabled:hover:bg-control-hover not-disabled:not-data-disabled:not-aria-disabled:aria-expanded:bg-control-hover data-[size=sm]:[&_svg:not([class*='size-'])]:size-3.5"

const RULE = <li role="separator" className="-mx-1 my-1 h-px bg-border" />

const ReserveTickContext = createContext<boolean>(true)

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
  const fieldLabel = field?.label?.toLowerCase()
  const explicitNoun = noun && noun !== "options" ? noun : undefined
  const named = Boolean(field?.active && summary)

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const ul = document.getElementById(listId)
    if (!ul) return
    if (search && event.target === searchRef.current && event.key === "Enter") {
      const first = ul.querySelector<HTMLButtonElement>("button:not([disabled])")
      event.preventDefault()
      first?.click()
      return
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return
    const all = Array.from(
      ul.querySelectorAll<HTMLButtonElement>("button:not([disabled])")
    )
    if (!all.length) return
    const at = document.activeElement as HTMLElement | null
    const inList = at instanceof HTMLButtonElement && ul.contains(at)
    if (!inList && (event.key === "Home" || event.key === "End")) return
    event.preventDefault()
    delete ul.dataset.ptr
    ul.dataset.kbd = "true"
    const index = inList ? all.indexOf(at) : -1
    const next =
      event.key === "Home"
        ? all[0]
        : event.key === "End"
          ? all[all.length - 1]
          : event.key === "ArrowDown"
            ? all[Math.min(all.length - 1, index + 1)]
            : index > 0
              ? all[index - 1]
              : search
                ? searchRef.current
                : all[0]
    next?.focus()
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled) return
        if (next) syncOnOpen()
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
            syncOnOpen()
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
                "inline-flex shrink-0 transition-colors duration-150 [&>svg]:size-3.5",
                field
                  ? "text-current"
                  : cn(
                      "text-muted-foreground",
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
            "pointer-events-none size-4 shrink-0 transition-[color,rotate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[size=sm]/select-trigger:size-3.5",
            field
              ? "text-current"
              : cn(
                  "text-muted-foreground",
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
        align="start"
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
                minWidth:
                  field && search
                    ? `max(var(--anchor-width), 13rem, ${minWidth}px)`
                    : `max(var(--anchor-width), ${minWidth}px)`,
              }
            : undefined
        }
        className={cn(
          "gap-1 p-1",
          field
            ? cn(
                "w-max max-w-[min(22rem,calc(100vw-2rem))]",
                search
                  ? "min-w-[max(var(--anchor-width),13rem)]"
                  : "min-w-(--anchor-width)"
              )
            : formWidth,
          popupClassName
        )}
        onKeyDown={onKeyDown}
      >
        {search ? (
          <div
            data-slot="select-header"
            className="-mx-1 flex flex-col gap-1.5 border-b border-border px-1.5 pt-0.5 pb-1.5"
          >
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                ref={searchRef}
                // eslint-disable-next-line no-restricted-syntax -- the list's own filter
                type="search"
                // No intrinsic width: the list is sized by its options, not
                // by the browser's default 20-character input.
                size={1}
                autoComplete="off"
                spellCheck={false}
                aria-label={`Search ${explicitNoun ?? fieldLabel ?? noun}`}
                aria-controls={listId}
                placeholder={
                  explicitNoun
                    ? searchPlaceholder
                    : fieldLabel
                      ? `Search ${fieldLabel}...`
                      : searchPlaceholder
                }
                value={query}
                onChange={(e) => {
                  hold()
                  setQuery(e.target.value)
                }}
                className={cn(
                  "h-8 pl-8 text-sm text-ellipsis shadow-none max-sm:text-base pointer-coarse:h-10 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden",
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
                  searchRef.current?.focus()
                }}
                className={cn(
                  "absolute top-1/2 right-[3px] -translate-y-1/2 pointer-coarse:right-[5px] pointer-coarse:size-7",
                  query
                    ? "scale-100 opacity-100"
                    : "pointer-events-none scale-75 opacity-0"
                )}
              />
            </div>
          </div>
        ) : null}
        <WidgetScroll scrollable={count > 8}>
          <ul
            id={listId}
            role="listbox"
            aria-multiselectable={multiselectable || undefined}
            aria-labelledby={labelledBy}
            aria-label={
              labelledBy ? undefined : (ariaLabel ?? field?.label ?? listLabel)
            }
            className="grid gap-0.5"
          >
            <ReserveTickContext value={reserveTick}>{rows}</ReserveTickContext>
          </ul>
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
  const tick = mark === "tick"
  const inheritedReserveTick = useContext(ReserveTickContext)
  const shouldReserveTick = reserveTick ?? inheritedReserveTick
  const showTickSlot = tick && (selected || quiet || shouldReserveTick)
  return (
    <li role="presentation">
      <button
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        aria-label={ariaLabel}
        data-default={dataDefault}
        translate={mono ? "no" : undefined}
        disabled={disabled}
        onClick={onSelect}
        onPointerMove={(event) => {
          if (disabled) return
          if (
            event.clientX === lastOptionPointer.x &&
            event.clientY === lastOptionPointer.y
          )
            return
          lastOptionPointer = { x: event.clientX, y: event.clientY }
          const list = event.currentTarget.closest<HTMLElement>(
            '[role="listbox"]'
          )
          if (!list) return
          delete list.dataset.kbd
          list.dataset.ptr = "true"
          const active = document.activeElement
          if (
            active instanceof HTMLElement &&
            active !== event.currentTarget &&
            active.getAttribute("role") === "option" &&
            list.contains(active)
          ) {
            event.currentTarget.focus({ preventScroll: true })
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === "ArrowDown" ||
            event.key === "ArrowUp" ||
            event.key === "Home" ||
            event.key === "End"
          ) {
            const list = event.currentTarget.closest<HTMLElement>(
              '[role="listbox"]'
            )
            if (list) {
              delete list.dataset.ptr
              list.dataset.kbd = "true"
            }
          }
        }}
        className={cn(
          "group/option flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm leading-5 outline-hidden select-none [[role=listbox]:not([data-kbd])_&]:not-disabled:hover:bg-accent [[role=listbox]:not([data-kbd])_&]:not-disabled:hover:text-accent-foreground [[role=listbox]:not([data-ptr])_&]:focus-visible:bg-accent [[role=listbox]:not([data-ptr])_&]:focus-visible:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity)",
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
              "bg-control flex size-4 shrink-0 items-center justify-center rounded-(--radius-checkbox) border border-box-line transition-[color,background-color,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              selected
                ? "border-transparent bg-primary text-primary-foreground"
                : "group-disabled/option:bg-transparent"
            )}
          >
            <CheckIcon
              className={cn(
                "size-3.5 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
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
              <span className="font-sans text-xs leading-4 text-muted-foreground tabular-nums [[role=listbox]:not([data-kbd])_&]:group-not-disabled/option:group-hover/option:text-accent-foreground [[role=listbox]:not([data-ptr])_&]:group-focus-visible/option:text-accent-foreground">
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
