"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field"
import { MinusIcon, PlusIcon } from "lucide-react"

import { isSaveChord } from "@/components/kit/form-bar"
import {
  type ControlNote,
  useFormFieldCheck,
  useFormFieldReset,
  useFormFieldSaid,
} from "@/components/kit/form-state"
import { FieldDescription, FieldError } from "@/components/ui/field"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { ashyMeta } from "@/lib/ashy-meta"
import { afterPress } from "@/lib/press"
import { groupSign, readNumber } from "@/lib/read-number"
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

/** What was typed since the field last printed its value. */
type Draft = {
  /** The text in the box. */
  text: string
  /** What Base UI is told instead: the same number in its own spelling. */
  read: string
  /** Why the text is not taken, if it is not. */
  problem: string | null
}

/**
 * The line under the field about the last text, and the one place that knows
 * whether a form has to be held: by a refused text nobody was told of. It goes
 * with the value it speaks of, whatever changes that.
 */
type Note = ControlNote & {
  /** The value in the box as this was said. */
  about: number | null
  /** Waiting for the press that left the field; on the page; a form was held for it. */
  stage: "waiting" | "shown" | "told"
}

/** The part of `next` that `before` did not have. */
function inserted(before: string, next: string): string {
  const most = Math.min(before.length, next.length)
  let start = 0
  while (start < most && before[start] === next[start]) start++
  let end = 0
  while (end < most - start && before.at(-1 - end) === next.at(-1 - end)) end++
  return next.slice(start, next.length - end)
}

/**
 * Numeric input built on Base UI `NumberField` with theme-matched stepper
 * controls, keyboard arrow stepping (Shift = largeStep, Alt = smallStep), and
 * min/max clamping — replacing raw `<input type="number">` OS steppers.
 * Typed and pasted text is read alike (`lib/read-number.ts`): "2 500 ms",
 * "−3", "0,5". What is not a number leaves the value as it was, and what is
 * past a limit becomes the limit; a line under the field says either.
 * As wide as its longest accepted number needs (`min` / `max` + `unit`, 160px
 * at least). A form (`FieldRow`, `FieldGroup`) sets its width (`--field-w`), so
 * it ends where its neighbours do; a phone gives it the full width.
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

  const [draft, setDraft] = useState<Draft | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [own, setOwn] = useState<number | null>(defaultValue ?? null)
  const current = value === undefined ? own : value
  // Stepped, undone, or set from outside: another number stands in the box.
  if (note && !Object.is(note.about, current)) setNote(null)
  const line = note?.stage === "waiting" ? null : note
  const saidByField = useFormFieldSaid(line)
  // A mistake found later, by the form or the server, is the newer word.
  const [seenInvalid, setSeenInvalid] = useState(invalid)
  if (seenInvalid !== invalid) {
    setSeenInvalid(invalid)
    if (invalid) setNote(null)
  }
  const inputRef = useRef<HTMLInputElement>(null)
  /** The text before the first edit: what a refused one goes back to. */
  const startRef = useRef<string | null>(null)
  /** `current`, also between a change and its render: limited and rounded. */
  const heldRef = useRef<number | null>(null)
  /** The group signs in the box do group: the field's own, or typed as such. */
  const ownGroupsRef = useRef(true)
  const caretRef = useRef<number | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (caretRef.current === null) return
    inputRef.current?.setSelectionRange(caretRef.current, caretRef.current)
    caretRef.current = null
  })

  const print = (figure: number) =>
    new Intl.NumberFormat(ashyMeta.numbers.locale, resolvedFormat).format(figure)
  const settle = () => {
    setDraft(null)
    startRef.current = null
    ownGroupsRef.current = true
  }
  const readText = (text: string, ownGroups = false) =>
    readNumber(text, {
      locale: ashyMeta.numbers.locale,
      format: resolvedFormat,
      unit,
      ownGroups,
    })
  /** What the field printed, as Base UI reads it: it knows few locales' digits. */
  const plain = (printed: string) => readText(printed, true) ?? printed
  /** What is wrong with a text, given what was read from it. */
  const problemOf = (text: string, read: string | null, kept: string) => {
    const still = kept ? `; ${kept} is still set` : ""
    if (read === null) {
      const typed = text.replace(/\s+/g, " ").trim()
      return `"${typed.length > 24 ? `${typed.slice(0, 24)}...` : typed}" is not a number${still}`
    }
    return read.startsWith("-") && min !== undefined && min >= 0
      ? `At least ${print(min)}${still}`
      : null
  }
  /** What the field does to a number it can read: its limits, whole numbers. */
  const limitOf = (read: string) => {
    const percent = resolvedFormat?.style === "percent"
    const figure = Number(read.replace(/[^\d-]/, "."))
    const value = percent ? figure / 100 : figure
    if (max !== undefined && value > max) return `At most ${print(max)}`
    if (min !== undefined && value < min) return `At least ${print(min)}`
    return resolvedFormat?.maximumFractionDigits === 0 &&
      !percent &&
      !Number.isInteger(value)
      ? "Whole numbers only"
      : null
  }
  /** Typing is done: what has to be said about it, if anything. */
  const verdict = () => {
    if (!draft) return null
    if (draft.problem) return { text: draft.problem, refused: true }
    const text = draft.read.trim() ? limitOf(draft.read) : null
    return text ? { text, refused: false } : null
  }
  /** Why a form has to wait. Once: what is said here is told. */
  const hold = () => {
    const problem =
      draft?.problem ??
      (note?.refused && note.stage !== "told" ? note.text : null)
    if (!problem) return null
    setNote({
      text: problem,
      refused: true,
      about: heldRef.current,
      stage: "told",
    })
    if (draft?.problem) settle()
    return problem
  }
  const holdRef = useRef(hold)
  useIsomorphicLayoutEffect(() => {
    heldRef.current = current
    holdRef.current = hold
  })
  useFormFieldCheck(hold)
  // Any form, checked or not, is held once by a refused text: what it would
  // send is not what was meant, and a dialog would close over the reason.
  useEffect(() => {
    const onSubmit = (event: SubmitEvent) => {
      const input = inputRef.current
      if (!input || event.target !== input.form || !holdRef.current()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      input.focus()
    }
    document.addEventListener("submit", onSubmit, true)
    return () => document.removeEventListener("submit", onSubmit, true)
  }, [])
  useFormFieldReset(() => {
    setNote(null)
    settle()
  })

  /** Base UI's input, told what the text means instead of the text. */
  const renderInput = (props: React.ComponentProps<"input">) => {
    const printed = String(props.value ?? "")
    const shown = draft && draft.read === printed ? draft.text : printed
    const sign = groupSign(ashyMeta.numbers.locale)
    const take = (
      text: string,
      ownGroups: boolean,
      nativeEvent: Event
    ) => {
      const start = (startRef.current ??= printed)
      const empty = text.trim() === ""
      const figure = empty ? "" : readText(text, ownGroups)
      const problem = empty ? null : problemOf(text, figure, start)
      // "12,500" typed so groups from here on, less a zero too.
      ownGroupsRef.current =
        ownGroups ||
        (figure !== null &&
          /\p{Nd}$/u.test(text) &&
          figure === readText(text, true))
      // Until it can be read, the value is the one before the edit.
      const read = problem || figure === null ? plain(start) : figure
      setNote(null)
      setDraft({ text, read, problem })
      props.onChange?.({
        nativeEvent,
        currentTarget: { value: read },
        target: { value: read },
      } as React.ChangeEvent<HTMLInputElement>)
    }
    return (
      <input
        {...props}
        value={shown}
        onChange={(event) => {
          const text = event.currentTarget.value
          const typed = inserted(shown, text)
          take(
            text,
            ownGroupsRef.current && !typed.includes(sign),
            event.nativeEvent
          )
        }}
        onPaste={(event) => {
          if (event.defaultPrevented || readOnly || disabled) return
          event.preventDefault()
          const pasted = event.clipboardData.getData("text/plain")
          if (!pasted.trim()) return
          const { selectionStart, selectionEnd } = event.currentTarget
          const from = selectionStart ?? shown.length
          const before = shown.slice(0, from)
          const after = shown.slice(selectionEnd ?? from)
          // Read by itself first: "2 500" put behind a "1" is 12500.
          const piece = readText(pasted) ?? pasted.trim()
          const text = before + piece + after
          const ownGroups = ownGroupsRef.current && !piece.includes(sign)
          const problem = problemOf(
            before || after ? text : pasted,
            readText(text, ownGroups),
            shown
          )
          if (problem) {
            setNote({
              text: problem,
              refused: true,
              about: heldRef.current,
              stage: "shown",
            })
            return
          }
          caretRef.current = from + piece.length
          // The paste itself was stopped, so it counts as typing.
          take(text, ownGroups, new Event("input"))
        }}
        onKeyDown={(event) => {
          // They move the cursor, as in every field; Base UI sets a limit.
          if (event.key === "Home" || event.key === "End") return
          const sends = event.key === "Enter" || isSaveChord(event.nativeEvent)
          const said = sends ? verdict() : null
          if (said) {
            settle()
            if (!said.refused && heldRef.current !== null) {
              // What is sent is what the box shows.
              const limited = print(heldRef.current)
              const text = plain(limited)
              setDraft({ text: limited, read: text, problem: null })
              props.onChange?.({
                nativeEvent: new Event("input"),
                currentTarget: { value: text },
                target: { value: text },
              } as React.ChangeEvent<HTMLInputElement>)
            }
            // Enter with a refused text is the one press that is held.
            const held = said.refused && event.key === "Enter"
            setNote({
              ...said,
              about: heldRef.current,
              stage: held ? "told" : "shown",
            })
            if (held) {
              event.preventDefault()
              return
            }
          }
          props.onKeyDown?.(event)
        }}
        onBlur={(event) => {
          const said = verdict()
          settle()
          props.onBlur?.(event)
          if (!said) return
          setNote({ ...said, about: heldRef.current, stage: "waiting" })
          // The line may move what is being pressed.
          afterPress(() =>
            setNote((last) =>
              last?.stage === "waiting" ? { ...last, stage: "shown" } : last
            )
          )
        }}
      />
    )
  }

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
      onValueChange={(next, details) => {
        if (!details.reason.startsWith("input-")) settle()
        heldRef.current = next
        setOwn(next)
        onValueChange?.(next)
      }}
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
          "--number-field-w": `var(--field-w, calc(max(10rem, ${autoMinWidth ?? "0px"}) + var(--number-field-coarse)))`,
        } as React.CSSProperties
      }
      className={cn(
        "relative [--number-field-coarse:0px] sm:pointer-coarse:[--number-field-coarse:1.5rem] min-w-0",
        fullWidth
          ? "w-full max-w-none"
          : "w-(--number-field-w) max-w-[min(100%,var(--number-field-w))] max-sm:w-full max-sm:max-w-full",
        className
      )}
    >
      <NumberFieldPrimitive.Group
        data-slot="number-field-group"
        data-invalid={invalid || undefined}
        className={cn(
          "group/number-field flex h-8 w-full min-w-0 items-center rounded-lg border border-input bg-control bg-clip-border shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-out data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) data-readonly:bg-control-readonly not-focus-within:not-data-disabled:not-data-invalid:data-readonly:border-border has-[[data-slot=number-field-input]:focus-visible]:border-ring has-[[data-slot=number-field-input]:focus-visible]:ring-3 has-[[data-slot=number-field-input]:focus-visible]:ring-halo",
          !invalid &&
            "hover:not-data-disabled:not-data-readonly:not-focus-within:border-control-set-line",
          TOUCH_FIELD,
          invalid && "border-danger-line"
        )}
      >
        <NumberFieldPrimitive.Decrement
          data-slot="number-field-decrement"
          aria-label="Decrease"
          className="touch-hit relative inline-flex h-full w-8 shrink-0 cursor-pointer items-center justify-center rounded-l-[max(0px,calc(var(--radius-lg)-1px))] border-r border-input group-data-readonly/number-field:border-border text-muted-foreground transition-colors duration-150 ease-out outline-none not-disabled:not-aria-disabled:not-data-readonly:hover:bg-hover not-disabled:not-aria-disabled:not-data-readonly:hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:cursor-not-allowed group-not-data-disabled/number-field:disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed group-not-data-disabled/number-field:aria-disabled:opacity-(--disabled-opacity) data-readonly:pointer-events-none group-not-data-disabled/number-field:data-readonly:opacity-(--disabled-opacity) in-data-[slot=field]:max-sm:w-10 in-data-[slot=field]:pointer-coarse:w-10"
        >
          <MinusIcon className="size-3.5" aria-hidden />
        </NumberFieldPrimitive.Decrement>

        <NumberFieldPrimitive.Input
          ref={inputRef}
          render={renderInput}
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
          className="touch-hit relative inline-flex h-full w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-[max(0px,calc(var(--radius-lg)-1px))] border-l border-input group-data-readonly/number-field:border-border text-muted-foreground transition-colors duration-150 ease-out outline-none not-disabled:not-aria-disabled:not-data-readonly:hover:bg-hover not-disabled:not-aria-disabled:not-data-readonly:hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:cursor-not-allowed group-not-data-disabled/number-field:disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed group-not-data-disabled/number-field:aria-disabled:opacity-(--disabled-opacity) data-readonly:pointer-events-none group-not-data-disabled/number-field:data-readonly:opacity-(--disabled-opacity) in-data-[slot=field]:max-sm:w-10 in-data-[slot=field]:pointer-coarse:w-10"
        >
          <PlusIcon className="size-3.5" aria-hidden />
        </NumberFieldPrimitive.Increment>
      </NumberFieldPrimitive.Group>
      {line && !saidByField ? (
        <div data-slot="number-field-note" className="pt-1.5">
          {line.refused ? (
            <FieldError>{line.text}</FieldError>
          ) : (
            <FieldDescription>{line.text}</FieldDescription>
          )}
        </div>
      ) : null}
      {/* Always there: a polite region is read only when its text changes. */}
      <span aria-live="polite" className="sr-only">
        {line && !line.refused ? line.text : null}
      </span>
    </NumberFieldPrimitive.Root>
  )
}
