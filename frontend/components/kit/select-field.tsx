"use client"

import { Fragment, useRef, useState } from "react"

import { useFilterField } from "@/components/kit/filter-context"
import { useFormPopoverLayout } from "@/components/kit/form-bar"
import {
  OptionList,
  OptionRow,
  OptionRows,
  useOptionItems,
  useOptionList,
} from "@/components/kit/option-list"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { num } from "@/lib/format"
import { TOUCH_SELECT } from "@/lib/touch-field"
import { cn } from "@/lib/utils"

const ACTIVE_TRIGGER =
  "border-control-set-line bg-control-set text-foreground not-disabled:not-data-disabled:hover:bg-control-set-hover not-disabled:not-data-disabled:aria-expanded:bg-control-set-hover not-disabled:not-data-disabled:data-popup-open:bg-control-set-hover disabled:border-input data-disabled:border-input"

export type SelectFieldOption<V extends string = string> = {
  value: V
  /** What the item and the trigger show. */
  label: React.ReactNode
  /** Plain text for the trigger and the accessible name when `label` is rich. */
  text?: string
  /** Muted text at the item's end ("3 items"); never on the trigger. */
  hint?: React.ReactNode
  disabled?: boolean
  /** Draw a rule above this option. */
  separator?: boolean
}

/**
 * THE single-value dropdown (docs/DESIGN_GUIDELINES.md §6 Dropdowns). As a
 * filter it is only for what truly takes one value (a preset, a chart's
 * metric): a filter by status, region, owner... is a `MultiSelect`.
 * - Flush-left labels (no left tick padding) + subtle selected tint +
 * flush-right muted hints with a trailing check icon after the hint when selected.
 * - Inside a `FilterField` (or past `searchAt` options): the kit's one
 * searchable listbox (`option-list.tsx`: popup, search, rows, keyboard,
 * shared with `MultiSelect`). In a filter it fits its longest option (never
 * narrower than the pill, 208px at least with a search box, 352px at most);
 * as a form field it fits its longest option from 208px (or the trigger) to
 * 480px. Search shows past `searchAt` (6) options. No internal `Clear`
 * footer: clearable filters use the `FilterField` pill's `×` button.
 * - Standalone short form selects (`<=6` options outside a `FilterField`) use
 * Base UI `<Select>` with matching trailing-check and subtle-tint items.
 */
export function SelectField<V extends string = string>({
  id,
  value,
  onValueChange,
  options,
  placeholder,
  size = "default",
  labelledBy,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  invalid: invalidProp,
  "aria-invalid": ariaInvalid,
  disabled,
  name,
  mono = false,
  icon,
  active = false,
  searchAt = 6,
  className,
  popupClassName,
}: {
  id?: string
  /** `null` shows the placeholder. */
  value: V | null
  onValueChange: (value: V) => void
  options: readonly SelectFieldOption<V>[]
  placeholder?: string
  /** `default` h-8 (forms, filter bars), `sm` h-7 (dense rows, popovers). */
  size?: "default" | "sm"
  labelledBy?: string
  "aria-label"?: string
  "aria-describedby"?: string
  invalid?: boolean
  "aria-invalid"?: boolean
  disabled?: boolean
  name?: string
  /** Mono values (versions, keys): trigger and items. */
  mono?: boolean
  /** Optional leading icon inside the trigger. */
  icon?: React.ReactNode
  /** Highlight trigger as an active filter (border + foreground text). */
  active?: boolean
  /** Past this many options, show a search input inside the dropdown (default 6). */
  searchAt?: number
  /** On the trigger: its width (`w-full`, `w-28`). */
  className?: string
  popupClassName?: string
}) {
  const invalid = invalidProp ?? ariaInvalid
  const textOf = (option: SelectFieldOption<V> | undefined) =>
    option
      ? (option.text ??
        (typeof option.label === "string" ? option.label : option.value))
      : ""
  const current = options.find((o) => o.value === value)
  const field = useFilterField()
  const shown = field && !field.active ? null : current
  const visibleSummary = shown ? textOf(shown) : ""
  const list = useOptionList()
  const usePopoverMenu = Boolean(field) || options.length > searchAt
  const showSearch = options.length > searchAt
  const filtered = useOptionItems(options, textOf, list.q)
  const [selectOpen, setSelectOpen] = useState(false)
  const selectTriggerRef = useRef<HTMLButtonElement>(null)
  const selectActionsRef = useRef<{
    close: () => void
    unmount: () => void
  } | null>(null)
  const selectLayout = useFormPopoverLayout({
    open: !usePopoverMenu && selectOpen,
    onAutoClose: () => selectActionsRef.current?.close(),
    triggerRef: selectTriggerRef,
  })

  if (usePopoverMenu) {
    return (
      <>
        {name ? <input type="hidden" name={name} value={value ?? ""} /> : null}
        <OptionList
          list={list}
          field={field}
          disabled={disabled}
          id={id}
          labelledBy={labelledBy}
          aria-label={ariaLabel}
          describedBy={describedBy}
          invalid={invalid}
          size={size}
          active={active || field?.active}
          summary={visibleSummary}
          translate={mono ? "no" : undefined}
          triggerClassName={[
            "min-w-0",
            !field && [
              "data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)]",
              TOUCH_SELECT,
            ],
            mono && "font-mono text-xs leading-5",
            active && !field && ACTIVE_TRIGGER,
            className,
          ]}
          icon={icon}
          iconLit={field?.active || active}
          formWidth="w-max max-w-[min(30rem,calc(100vw-2rem))] min-w-[max(var(--anchor-width),13rem)]"
          popupClassName={popupClassName}
          search={showSearch}
          noun="options"
          listLabel="Options"
          searchPlaceholder="Search..."
          reserveTick={value !== null}
          count={filtered.length}
          empty={filtered.length === 0}
          rows={
            <OptionRows
              items={filtered}
              reserveTick={value !== null}
              render={({ option }) => (
                <OptionRow
                  key={option.value}
                  mark="tick"
                  mono={mono}
                  reserveTick={value !== null}
                  selected={value === option.value}
                  disabled={
                    option.disabled ||
                    (option.hint === 0 && value !== option.value)
                  }
                  onSelect={() => {
                    onValueChange(option.value)
                    list.setOpen(false)
                  }}
                  label={option.label}
                  hint={option.hint}
                />
              )}
            />
          }
        >
          <span
            className={cn(
              "truncate",
              !shown && !field && "text-muted-foreground",
              (field?.active || active) && "font-medium text-foreground"
            )}
          >
            {shown ? shown.label : field ? field.label : (placeholder ?? "")}
          </span>
        </OptionList>
      </>
    )
  }

  return (
    <Select<V>
      actionsRef={selectActionsRef}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next)
      }}
      onOpenChange={(next) => {
        if (next) selectLayout.syncOnOpen()
        setSelectOpen(next)
      }}
      disabled={disabled}
      name={name}
      items={options.map((o) => ({ value: o.value, label: textOf(o) }))}
    >
      <SelectTrigger
        ref={selectTriggerRef}
        id={id}
        size={size}
        aria-labelledby={labelledBy}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        data-active={active ? "true" : undefined}
        translate={mono ? "no" : undefined}
        className={cn(
          "group/select-trigger min-w-0",
          mono && "font-mono text-xs leading-5",
          active && ACTIVE_TRIGGER,
          className
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {icon ? (
            <span
              className={cn(
                "inline-flex shrink-0 text-muted-foreground transition-colors duration-150 [[aria-expanded=true]_&]:text-foreground [[data-popup-open]_&]:text-foreground [&>svg]:size-3.5",
                !disabled && "group-hover/select-trigger:text-foreground",
                active && "text-foreground"
              )}
              aria-hidden
            >
              {icon}
            </span>
          ) : null}
          <SelectValue className="min-w-0">
            <span
              className={cn(
                "truncate",
                !shown && "text-muted-foreground",
                active && "font-medium text-foreground"
              )}
            >
              {shown ? shown.label : (placeholder ?? "")}
            </span>
          </SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent
        align="start"
        collisionPadding={selectLayout.collisionPadding}
        finalFocus={selectLayout.finalFocus}
        className={cn(
          "w-max max-w-[min(30rem,calc(100vw-2rem))] min-w-(--anchor-width)",
          popupClassName
        )}
      >
        {options.map((option) => (
          <Fragment key={option.value}>
            {option.separator ? <SelectSeparator /> : null}
            <SelectItem
              value={option.value}
              label={textOf(option)}
              disabled={
                option.disabled ||
                (option.hint === 0 && value !== option.value)
              }
              translate={mono ? "no" : undefined}
              className={cn(mono && "font-mono text-xs leading-5")}
            >
              <span className="flex w-full min-w-0 items-center justify-between gap-3">
                <span className="truncate">{option.label}</span>
                {option.hint !== undefined ? (
                  <span className="shrink-0 font-sans text-xs leading-4 text-muted-foreground tabular-nums group-focus/select-item:text-accent-foreground group-data-highlighted/select-item:text-accent-foreground">
                    {typeof option.hint === "number"
                      ? num(option.hint)
                      : option.hint}
                  </span>
                ) : null}
              </span>
            </SelectItem>
          </Fragment>
        ))}
      </SelectContent>
    </Select>
  )
}
