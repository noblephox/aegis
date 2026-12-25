"use client"

import { useContext, useEffect, useId, useRef, useState } from "react"
import { SearchIcon, XIcon } from "lucide-react"

import { FilterResetContext } from "@/components/kit/filter-context"
import { Input } from "@/components/ui/input"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { handOver, readEarlyText } from "@/lib/early-text"
import { isTypingTarget } from "@/lib/shortcuts"
import { TOUCH_CLEAR, TOUCH_CLEAR_PADDING } from "@/lib/touch-field"
import { cn } from "@/lib/utils"

/**
 * Shared 14px inline clear (`×`) button for inputs, pickers and filter pills.
 * `on-control`: it lies over its field as often as in it, so it says itself that
 * it stands on a control. Under the pointer or the keyboard it is one step more
 * than the lit field.
 * Touch: a 40px hit area (`touch-hit`) over its field's end, same look.
 */
export function ClearButton({
  surface = "input",
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "type" | "children"> & {
  /** `"pill"` sits over a lit/hoverable filter or date pill (`hover:bg-press`); `"input"` sits over a resting text input (`hover:bg-hover`). */
  surface?: "input" | "pill"
}) {
  return (
    <button
      type="button"
      data-slot="clear-button"
      className={cn(
        "on-control touch-hit relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-150 ease-out outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-halo disabled:pointer-events-none disabled:opacity-(--disabled-opacity) aria-disabled:pointer-events-none aria-disabled:opacity-(--disabled-opacity)",
        surface === "pill"
          ? "hover:bg-press focus-visible:bg-press"
          : "hover:bg-hover focus-visible:bg-hover",
        className
      )}
      {...props}
    >
      <XIcon className="size-3.5" aria-hidden />
    </button>
  )
}

/**
 * The list search box: a glob or substring (`acme_*`), debounced, `/` focuses it from anywhere on the page, Esc clears.
 * Keeps its own text while typing; `value` from the URL resyncs it.
 *
 *   <SearchInput id="name" value={params.name} onChange={(name) => setParams({ name })}
 *     placeholder="Name or glob" aria-describedby="name-hint" />
 */
export function SearchInput({
  id,
  value,
  onChange,
  placeholder = "Search",
  debounceMs = 250,
  slashShortcut = true,
  className,
  ...rest
}: {
  /** Optional DOM id (defaults via `useId()` for standalone toolbars). */
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  debounceMs?: number
  /** `/` focuses this input (one per page). */
  slashShortcut?: boolean
  className?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
}) {
  const autoId = useId()
  const inputId = id ?? autoId
  const resetSeq = useContext(FilterResetContext)
  const [text, setText] = useState(() => (value.trim() ? value : ""))
  const [seen, setSeen] = useState(value)
  const [seenReset, setSeenReset] = useState(resetSeq)
  const ref = useRef<HTMLInputElement>(null)
  const latest = useRef(onChange)
  const lastEmitted = useRef(value.trim())
  useEffect(() => {
    latest.current = onChange
  })

  // Text typed before the page had loaded searches too.
  useEffect(() => {
    const typed = ref.current && readEarlyText(ref.current)
    if (typed) handOver([typed])
  }, [])

  // The URL changed under us (Clear filters, Back) or FilterBar Reset fired: take its value.
  if (seenReset !== resetSeq) {
    setSeenReset(resetSeq)
    setSeen(value)
    setText(value.trim() ? value : "")
  } else if (seen !== value) {
    setSeen(value)
    if (text.trim() !== value.trim()) setText(value.trim() ? value : "")
  }

  useEffect(() => {
    lastEmitted.current = value.trim()
  }, [value])

  const emit = (next: string) => {
    const normalized = next.trim()
    if (normalized === lastEmitted.current) return
    lastEmitted.current = normalized
    latest.current(normalized)
  }

  useEffect(() => {
    if (text.trim() === lastEmitted.current) return
    const timer = setTimeout(() => emit(text), debounceMs)
    const cancelOnNav = (event: MouseEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("a[href]")) {
        clearTimeout(timer)
        setText(lastEmitted.current)
      }
    }
    document.addEventListener("click", cancelOnNav, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("click", cancelOnNav, true)
    }
  }, [text, value, debounceMs])

  useEffect(() => {
    if (!slashShortcut) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
        return
      // Not while typing, nor in a menu or dialog (the command palette).
      if (event.defaultPrevented || isTypingTarget(document.activeElement))
        return
      event.preventDefault()
      ref.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [slashShortcut])

  const ariaLabel = rest["aria-label"]
  const ariaLabelledBy = rest["aria-labelledby"]
  useIsomorphicLayoutEffect(() => {
    const input = ref.current
    if (!input || ariaLabel || ariaLabelledBy || !id) return
    if (!input.labels?.length) {
      input.setAttribute("aria-label", placeholder)
    } else {
      input.removeAttribute("aria-label")
    }
  }, [ariaLabel, ariaLabelledBy, id, placeholder])

  const hasQuery = text.trim().length > 0

  return (
    <div
      data-slot="search-input"
      className={cn("relative w-full sm:w-64", className)}
    >
      <SearchIcon
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={ref}
        id={inputId}
        // eslint-disable-next-line no-restricted-syntax -- SearchInput primitive
        type="search"
        value={text}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text) {
            event.preventDefault()
            setText("")
            emit("")
          } else if (event.key === "Enter") {
            emit(text)
          }
        }}
        aria-label={ariaLabel ?? (!id && !ariaLabelledBy ? placeholder : undefined)}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={rest["aria-describedby"]}
        aria-keyshortcuts={slashShortcut ? "/" : undefined}
        // The clear button's room is only reserved while there is text, so
        // the placeholder gets the full width; a hint that still does not
        // fit ends in an ellipsis instead of a clipped glyph.
        data-active={hasQuery ? "true" : undefined}
        className={cn(
          "h-8 pl-8 text-ellipsis max-sm:text-base pointer-coarse:h-10 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden",
          hasQuery
            ? cn("pr-8 pointer-coarse:pr-10", TOUCH_CLEAR_PADDING)
            : "pr-2.5"
        )}
      />
      <ClearButton
        aria-label="Clear search"
        aria-hidden={!hasQuery || undefined}
        tabIndex={hasQuery ? 0 : -1}
        onClick={() => {
          if (!hasQuery) return
          setText("")
          emit("")
          ref.current?.focus()
        }}
        className={cn(
          "absolute top-1/2 right-1 -translate-y-1/2 pointer-coarse:right-1.5 pointer-coarse:size-7",
          hasQuery
            ? "scale-100 opacity-100"
            : "pointer-events-none scale-75 opacity-0",
          TOUCH_CLEAR
        )}
      />
    </div>
  )
}
