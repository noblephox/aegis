"use client"

import * as React from "react"
import { useEffect, useRef, useState } from "react"
import { CircleAlertIcon } from "lucide-react"

import {
  focusField,
  focusFormBarErrors,
  focusFormBarStatus,
} from "@/components/kit/form-bar"
import { SignInAgain } from "@/components/kit/sign-in-again"
import {
  describeError,
  fieldErrors,
  isSessionEnded,
  SESSION_ENDED_SAVE,
} from "@/lib/api"
import { cn } from "@/lib/utils"

/**
 * Dialog-level error banner for form or confirmation errors that cannot attach
 * to one specific field (`otherErrors` from `useFormErrors`, or a failed
 * `ConfirmDialog` action). Focusable by `focusFirstError` via `data-slot="dialog-error"`.
 */
export function DialogError({
  message,
  errors,
  children,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  /** Single error message; renders nothing when empty or nullish. */
  message?: string | null
  /** Multiple dialog-level errors (e.g. `otherErrors` from `useFormErrors`). */
  errors?: readonly string[]
  children?: React.ReactNode
}) {
  const list = errors?.filter(Boolean)
  const content =
    children ??
    message ??
    (list && list.length === 1 ? (
      list[0]
    ) : list && list.length > 1 ? (
      <ul className="ml-4 flex list-disc flex-col gap-1">
        {list.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    ) : null)
  if (!content) return null
  return (
    <div
      role="alert"
      data-slot="dialog-error"
      tabIndex={-1}
      className={cn(
        "flex animate-in items-center gap-3 rounded-lg border border-danger-edge bg-danger-bg px-3 py-2 text-sm leading-5 text-danger-fg duration-150 ease-out fade-in-0 outline-none focus-visible:ring-3 focus-visible:ring-halo motion-reduce:animate-none",
        className
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <CircleAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0"
        />
        <div className="min-w-0 flex-1 break-words">{content}</div>
      </div>
      <SignInAgain reasons={[message, ...(list ?? [])]} />
    </div>
  )
}

/**
 * Goes to the form's first invalid field (`<Field data-invalid>`). With none,
 * focuses a dialog-level error banner (`[data-slot="dialog-error"]`) when
 * present, then the save bar's own red reason, otherwise its status line.
 */
export function focusFirstError(form: HTMLElement | null) {
  const field = form?.querySelector<HTMLElement>(
    "[data-slot=field][data-invalid=true]"
  )
  if (field) {
    focusField(field)
    return
  }
  const dialogError = form?.querySelector<HTMLElement>(
    '[data-slot="dialog-error"]'
  )
  if (dialogError) {
    dialogError.scrollIntoView?.({ block: "nearest" })
    dialogError.focus({ preventScroll: true })
    return
  }
  if (!focusFormBarErrors(form)) focusFormBarStatus(form)
}

/**
 * A form's refused saves (docs/DESIGN_GUIDELINES.md §7 Inputs and forms):
 * each message under its field, the rest in the bar, the cursor in the first
 * wrong field, and a field's message gone as soon as that field is edited.
 * A page's form gets all this from `useFormState`; on its own this is for a
 * form in a dialog or a sheet.
 *
 *   const { formRef, errors, otherErrors, refuse, fail, clears, reset } =
 *     useFormErrors(["name", "owner"])
 *   <form ref={formRef} noValidate onSubmit={...}>
 *     <Field data-invalid={Boolean(errors.name) || undefined}>
 *       <SelectField onValueChange={clears("name", setName)}
 *         aria-invalid={Boolean(errors.name) || undefined} />
 *       {errors.name ? <FieldError>{errors.name}</FieldError> : null}
 *     </Field>
 *     <FormBar errors={otherErrors}>
 *
 * - `refuse(fields, other?)`: the form's own checks failed.
 * - `fail(error)`: the save failed. A 422 lands on `names`, its leftovers and
 *   any other error in `otherErrors`. Every name in `names` must have a
 *   field that shows it: nothing else will.
 * - `clears(name, set)`: `set`, dropping the field's error too; `clear(name)`
 *   alone for an event handler. `reset()` before a try, or on Discard.
 */
export function useFormErrors<K extends string>(names: readonly K[]) {
  const formRef = useRef<HTMLFormElement>(null)
  const [errors, setErrors] = useState<Partial<Record<K, string>>>({})
  const [otherErrors, setOtherErrors] = useState<string[]>([])
  const [refusals, setRefusals] = useState(0)

  // After the render that marks the fields (and turns Save back on).
  useEffect(() => {
    if (!refusals) return
    const form = formRef.current
    const dialog = document.querySelector("[role=alertdialog],[role=dialog]")
    if (!dialog || dialog.contains(form)) {
      focusFirstError(form)
      return
    }
    // A confirm over the form (it asked before saving) hands focus back to
    // its opener as it unmounts: go after that.
    let timer: number | undefined
    const gone = new MutationObserver(() => {
      if (dialog.isConnected) return
      gone.disconnect()
      timer = window.setTimeout(() => focusFirstError(form), 0)
    })
    gone.observe(document.body, { childList: true, subtree: true })
    return () => {
      gone.disconnect()
      window.clearTimeout(timer)
    }
  }, [refusals])

  const refuse = (fields: Partial<Record<K, string>>, other: string[] = []) => {
    setErrors(fields)
    setOtherErrors(other)
    setRefusals((n) => n + 1)
  }
  const clear = (name: K) =>
    setErrors((prev) => {
      if (!(name in prev)) return prev
      const next = { ...prev }
      delete next[name]
      return next
    })

  return {
    formRef,
    errors,
    otherErrors,
    refuse,
    fail: (error: unknown) => {
      if (isSessionEnded(error)) return refuse({}, [SESSION_ENDED_SAVE])
      const { fields, other } = fieldErrors(error, names)
      const known = Object.keys(fields).length > 0 || other.length > 0
      refuse(fields, known ? other : [describeError(error)])
    },
    clear,
    clears:
      <T,>(name: K, set: (value: T) => void) =>
      (value: T) => {
        clear(name)
        set(value)
      },
    reset: () => {
      setErrors({})
      setOtherErrors([])
    },
  }
}
