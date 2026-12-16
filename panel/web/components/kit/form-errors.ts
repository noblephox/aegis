"use client"

import { useEffect, useRef, useState } from "react"

import { focusField, focusFormBarStatus } from "@/components/kit/form-bar"
import { describeError, fieldErrors } from "@/lib/api"

/**
 * Goes to the form's first invalid field (`<Field data-invalid>`). With none,
 * focuses the save bar's status line.
 */
export function focusFirstError(form: HTMLElement | null) {
  const field = form?.querySelector<HTMLElement>(
    "[data-slot=field][data-invalid=true]"
  )
  if (field) focusField(field)
  else focusFormBarStatus(form)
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
      const { fields, other } = fieldErrors(error, names)
      const known = Object.keys(fields).length > 0 || other.length > 0
      refuse(fields, known ? other : [describeError(error)])
    },
    clear,
    clears:
      <T>(name: K, set: (value: T) => void) =>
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
