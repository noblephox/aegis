"use client"

import { useEffect, useMemo, useRef, useState } from "react"

import { titleWhenCut } from "@/components/kit/cut-text"
import { useFormPopoverLayout } from "@/components/kit/form-bar"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox"
import { cn } from "@/lib/utils"

export type SearchSelectOption = {
  value: string
  label: string
  /** A muted second line ("used by 3 projects", "extends Default"). */
  detail?: string
}

/**
 * A pick from many (docs/DESIGN_GUIDELINES.md §5): a searchable Combobox, `h-8`, never a
 * long plain Select. The input shows the picked item while closed (with its
 * full text as `title`) and is the search box while open; open option rows
 * omit `title` so native tooltips never overlap the listbox.
 * The input never grows wider than its column (a 95-character option can't
 * widen a phone form).
 *
 *   <SearchSelect id="owner" options={...} value={id} onChange={setId}
 *     placeholder="Pick an owner" noun="owners" />
 */
export function SearchSelect({
  id,
  options,
  value,
  onChange,
  placeholder,
  noun = "items",
  disabled = false,
  invalid,
  describedBy,
  labelledBy,
  "aria-label": ariaLabel,
  className,
}: {
  id?: string
  options: SearchSelectOption[]
  value: string
  onChange: (value: string) => void
  placeholder: string
  /** Plural noun for "No <noun> match" */
  noun?: string
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  labelledBy?: string
  "aria-label"?: string
  className?: string
}) {
  const selected = options.find((o) => o.value === value) ?? null
  // `null` = the user has not typed since the popup opened: the input shows
  // the picked name and the list shows EVERY option (the picked one
  // highlighted). Only typing (reason "input-change") sets a query; Base UI
  // also writes the item's string back on pick / close / Escape, which must
  // never become a filter (or the list would open with one row).
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // The popup lines up with the whole field (input + chevron), as Select's
  // popup does with its trigger, not with the inner input.
  const anchor = useComboboxAnchor()
  const selectOnOpenRef = useRef(false)
  const { collisionPadding, syncOnOpen, finalFocus } = useFormPopoverLayout({
    open,
    onAutoClose: () => setOpen(false),
    triggerRef: inputRef,
    anchorRef: anchor,
  })
  useEffect(() => {
    if (!open || !selectOnOpenRef.current) return
    const raf = window.requestAnimationFrame(() => {
      if (!selectOnOpenRef.current) return
      selectOnOpenRef.current = false
      const el = inputRef.current
      if (el && document.activeElement === el && el.value) el.select()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [open])
  const filtered = useMemo(() => {
    const q = query?.trim().toLowerCase()
    if (!q) return options
    return options.filter((o) =>
      `${o.label} ${o.detail ?? ""}`.toLowerCase().includes(q)
    )
  }, [options, query])
  // One item height per list (docs/DESIGN_GUIDELINES.md §6): two-line rows when any option
  // carries a detail, so a list never mixes 32px and 48px rows.
  const twoLine = options.some((o) => o.detail)
  return (
    <Combobox<SearchSelectOption>
      items={options}
      filteredItems={filtered}
      value={selected}
      open={open}
      autoHighlight
      disabled={disabled}
      inputValue={open ? (query ?? selected?.label ?? "") : (selected?.label ?? "")}
      onInputValueChange={(next, details) => {
        if (details.reason === "escape-key") {
          details.allowPropagation()
          return
        }
        if (details.reason === "input-change") {
          selectOnOpenRef.current = false
          setQuery(next)
        } else if (details.reason === "input-clear") {
          setQuery("")
        }
      }}
      onOpenChange={(next, details) => {
        if (next && disabled) return
        if (next) {
          syncOnOpen()
          if (details.reason !== "input-change") {
            setQuery(null)
            if (selected) selectOnOpenRef.current = true
          }
        } else {
          selectOnOpenRef.current = false
        }
        setOpen(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) setQuery(null)
      }}
      onValueChange={(item, details) => {
        if (details.reason === "escape-key") {
          details.allowPropagation()
          return
        }
        if (item) onChange(item.value)
      }}
      // The input shows the name only; the detail is a second line in the
      // list and part of the search (`filtered` above).
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
    >
      <ComboboxInput
        ref={inputRef}
        groupRef={anchor}
        id={id}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return
          if (open) {
            e.preventDefault()
          } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
            // Closed, it is a picker: Enter opens it, never sends the form.
            e.preventDefault()
            syncOnOpen()
            setQuery(null)
            if (selected) selectOnOpenRef.current = true
            setOpen(true)
          }
        }}
        onFocus={(e) => {
          if (!open && e.currentTarget.value) {
            selectOnOpenRef.current = true
            e.currentTarget.select()
          }
        }}
        onMouseUp={(e) => {
          if (selectOnOpenRef.current) {
            selectOnOpenRef.current = false
            e.preventDefault()
            e.currentTarget.select()
          }
        }}
        title={
          !open && selected?.detail
            ? `${selected.label} (${selected.detail})`
            : undefined
        }
        onPointerEnter={
          !open && selected && !selected.detail
            ? titleWhenCut(selected.label)
            : (e) => {
                if (open || !selected?.detail) {
                  e.currentTarget.removeAttribute("title")
                }
              }
        }
        placeholder={placeholder}
        className={cn(
          "w-full min-w-0 transition-[color,background-color,border-color,box-shadow] duration-150 [&_input]:truncate",
          className
        )}
      />
      <ComboboxContent
        anchor={anchor}
        collisionPadding={collisionPadding}
        finalFocus={finalFocus}
        className={cn(
          "w-(--anchor-width) max-w-[calc(100vw-2rem)] min-w-72",
          // Half of the sixth row (48px each) shows.
          twoLine && "[--two-line-list-h:17.375rem]"
        )}
      >
        <ComboboxEmpty className="text-sm leading-5">No {noun} match</ComboboxEmpty>
        <ComboboxList>
          {(item: SearchSelectOption) => (
            <ComboboxItem key={item.value} value={item}>
              {/* Two-line lists keep one row height (name + detail line);
                  a name without a detail is centred in it, not top-aligned. */}
              <span
                className={cn(
                  "grid min-w-0",
                  twoLine && "min-h-9 content-center"
                )}
              >
                <span className="truncate">{item.label}</span>
                {item.detail ? (
                  <span className="truncate text-xs text-muted-foreground group-data-highlighted/combobox-item:text-foreground">
                    {item.detail}
                  </span>
                ) : null}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
