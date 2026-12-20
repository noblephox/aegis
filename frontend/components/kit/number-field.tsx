"use client"

import { useMemo, useRef } from "react"
import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field"
import { MinusIcon, PlusIcon } from "lucide-react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { ashyMeta } from "@/lib/ashy-meta"
import { TOUCH_FIELD } from "@/lib/touch-field"
import { cn } from "@/lib/utils"

export interface NumberFieldProps {
  id?: string
  name?: string
  value?: number | null
  defaultValue?: number
  onValueChange?: (value: number | null) => void
  min?: number
  max?: number
  step?: number
  smallStep?: number
  largeStep?: number
  /** Optional unit shown inline before the increment button (e.g. "days", "ms"). */
  unit?: string
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  /** Mark invalid (pairs with Field `data-invalid` and FieldError). */
  invalid?: boolean
  /** Accessible label when no external FieldLabel points at `id`. */
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
  format?: Intl.NumberFormatOptions
  /** Fill the available column width instead of capping to value width. */
  fullWidth?: boolean
  className?: string
}

/**
 * Numeric input built on Base UI `NumberField` with theme-matched stepper
 * controls, keyboard arrow stepping (Shift = largeStep, Alt = smallStep), and
 * min/max clamping — replacing raw `<input type="number">` OS steppers.
 * As wide as its longest accepted number needs (`min` / `max` + `unit`, 160px
 * at least), in a form column too; a phone gives it the full width. A caller
 * widens it, for a reason, with `max-w-none`.
 */
export function NumberField({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  min,
  max,
  step,
  smallStep,
  largeStep,
  unit,
  placeholder,
  disabled,
  readOnly,
  required,
  invalid,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  format,
  fullWidth = false,
  className,
}: NumberFieldProps) {
  const rootRef = useRef<HTMLDivElement>(null)

  const effectiveStep = step ?? 1

  // Base UI mirrors `min`, `max`, and `step` onto a hidden `<input type="number">`
  // for form submission. When `min` and `step` are not aligned (e.g. min=10,
  // step=50, value=500), native HTML5 `stepMismatch` blocks form submit. Keep
  // `step` on Base UI for buttons/keys while setting `step="any"` on the hidden
  // native input so any value inside `[min, max]` validates cleanly.
  useIsomorphicLayoutEffect(() => {
    const sibling = rootRef.current?.nextElementSibling
    const hidden =
      sibling instanceof HTMLInputElement && sibling.type === "number"
        ? sibling
        : rootRef.current?.querySelector<HTMLInputElement>(
            'input[type="number"]'
          )
    if (hidden) hidden.step = "any"
  }, [effectiveStep, min, max])

  const hasExplicitPrecision =
    format?.maximumFractionDigits !== undefined ||
    format?.minimumFractionDigits !== undefined ||
    format?.maximumSignificantDigits !== undefined ||
    format?.minimumSignificantDigits !== undefined ||
    format?.style === "percent" ||
    format?.style === "currency"

  // Apply integer-only rounding only when the caller explicitly declares an
  // integer `step` (without fractional bounds/smallStep or explicit precision
  // format). Generic fields that omit `step` (such as QueryFilters numeric
  // inputs) keep decimals intact while still stepping by 1 on +/- clicks.
  const integerOnly =
    step !== undefined &&
    step > 0 &&
    Number.isInteger(step) &&
    (smallStep === undefined || Number.isInteger(smallStep)) &&
    (min === undefined || Number.isInteger(min)) &&
    (max === undefined || Number.isInteger(max)) &&
    !hasExplicitPrecision

  const resolvedFormat = useMemo<Intl.NumberFormatOptions | undefined>(
    () => (integerOnly ? { ...format, maximumFractionDigits: 0 } : format),
    [integerOnly, format]
  )

  const autoMinWidth = useMemo(() => {
    const candidates = [min, max, value, defaultValue].filter(
      (n): n is number => typeof n === "number" && Number.isFinite(n)
    )
    if (candidates.length === 0 && !unit) return undefined
    let formatter: Intl.NumberFormat | null = null
    try {
      formatter = new Intl.NumberFormat(ashyMeta.numbers.locale, resolvedFormat)
    } catch {
      formatter = null
    }
    const maxDigitsCh = candidates.reduce((widest, n) => {
      const formatted = formatter ? formatter.format(n) : String(n)
      return Math.max(widest, formatted.length)
    }, 3)
    const unitCh = unit ? unit.length + 1 : 0
    // 2 x 2rem steppers (4rem) + input horizontal padding (1.25rem) + unit spacing/buffer (1.75rem).
    return `calc(${maxDigitsCh + unitCh}ch + 7rem)`
  }, [min, max, value, defaultValue, resolvedFormat, unit])

  // Base UI defaults smallStep to 0.1; keep Alt+Arrow stepping integral when
  // the field explicitly declares integer stepping or zero fraction digits.
  const resolvedSmallStep =
    smallStep ??
    (integerOnly || format?.maximumFractionDigits === 0
      ? effectiveStep % 10 === 0
        ? Math.max(1, effectiveStep / 10)
        : 1
      : undefined)

  return (
    <NumberFieldPrimitive.Root
      ref={rootRef}
      id={id}
      name={name}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(next)}
      min={min}
      max={max}
      step={effectiveStep}
      smallStep={resolvedSmallStep}
      largeStep={largeStep}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      locale={ashyMeta.numbers.locale}
      format={resolvedFormat}
      data-slot="number-field"
      style={
        {
          minWidth: autoMinWidth ? `min(100%, ${autoMinWidth})` : undefined,
          "--number-field-w": `max(var(--number-field-row-cap, 10rem), ${autoMinWidth ?? "0px"})`,
        } as React.CSSProperties
      }
      className={cn(
        "[--number-field-coarse:0px] sm:pointer-coarse:[--number-field-coarse:1.5rem] min-w-0",
        fullWidth
          ? "w-full max-w-none"
          : "w-40 max-w-[min(100%,calc(var(--number-field-w)+var(--number-field-coarse)))] max-sm:w-full max-sm:max-w-full sm:pointer-coarse:w-[min(100%,calc(var(--number-field-w)+var(--number-field-coarse)))]",
        className
      )}
    >
      <NumberFieldPrimitive.Group
        data-slot="number-field-group"
        data-invalid={invalid || undefined}
        className={cn(
          "group/number-field flex h-8 w-full min-w-0 items-center rounded-lg border border-input bg-control bg-clip-padding shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) data-readonly:bg-control-readonly not-focus-within:not-data-disabled:not-data-invalid:data-readonly:border-border has-[[data-slot=number-field-input]:focus-visible]:border-ring has-[[data-slot=number-field-input]:focus-visible]:ring-3 has-[[data-slot=number-field-input]:focus-visible]:ring-halo",
          !invalid &&
            "hover:not-data-disabled:not-data-readonly:not-focus-within:border-control-set-line",
          TOUCH_FIELD,
          invalid && "border-danger-line"
        )}
      >
        <NumberFieldPrimitive.Decrement
          data-slot="number-field-decrement"
          aria-label="Decrease"
          className="touch-hit relative inline-flex h-full w-8 shrink-0 cursor-pointer items-center justify-center rounded-l-[max(0px,calc(var(--radius-lg)-1px))] border-r border-input group-data-readonly/number-field:border-border text-muted-foreground transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none not-disabled:not-aria-disabled:not-data-readonly:hover:bg-hover not-disabled:not-aria-disabled:not-data-readonly:hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:cursor-not-allowed group-not-data-disabled/number-field:disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed group-not-data-disabled/number-field:aria-disabled:opacity-(--disabled-opacity) data-readonly:pointer-events-none group-not-data-disabled/number-field:data-readonly:opacity-(--disabled-opacity) in-data-[slot=field]:max-sm:w-10 in-data-[slot=field]:pointer-coarse:w-10"
        >
          <MinusIcon className="size-3.5" aria-hidden />
        </NumberFieldPrimitive.Decrement>

        <NumberFieldPrimitive.Input
          data-slot="number-field-input"
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.currentTarget.form) {
              e.currentTarget.blur()
              e.currentTarget.focus()
            }
          }}
          className="h-full w-0 min-w-0 flex-1 bg-transparent px-2.5 text-sm text-ellipsis text-foreground tabular-nums outline-none placeholder:text-placeholder max-sm:text-base pointer-coarse:text-base"
        />

        {unit ? (
          <span
            data-slot="number-field-unit"
            className="shrink-0 pr-2.5 text-sm leading-5 text-muted-foreground select-none max-sm:text-base max-sm:leading-6 pointer-coarse:text-base pointer-coarse:leading-6"
          >
            {unit}
          </span>
        ) : null}

        <NumberFieldPrimitive.Increment
          data-slot="number-field-increment"
          aria-label="Increase"
          className="touch-hit relative inline-flex h-full w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-[max(0px,calc(var(--radius-lg)-1px))] border-l border-input group-data-readonly/number-field:border-border text-muted-foreground transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none not-disabled:not-aria-disabled:not-data-readonly:hover:bg-hover not-disabled:not-aria-disabled:not-data-readonly:hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:cursor-not-allowed group-not-data-disabled/number-field:disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed group-not-data-disabled/number-field:aria-disabled:opacity-(--disabled-opacity) data-readonly:pointer-events-none group-not-data-disabled/number-field:data-readonly:opacity-(--disabled-opacity) in-data-[slot=field]:max-sm:w-10 in-data-[slot=field]:pointer-coarse:w-10"
        >
          <PlusIcon className="size-3.5" aria-hidden />
        </NumberFieldPrimitive.Increment>
      </NumberFieldPrimitive.Group>
    </NumberFieldPrimitive.Root>
  )
}
