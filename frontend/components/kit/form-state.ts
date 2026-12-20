"use client"

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import type { Change } from "@/components/kit/change-list"
import { focusFormBarStatus } from "@/components/kit/form-bar"
import { useFormErrors } from "@/components/kit/form-errors"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { num } from "@/lib/format"

type ControlCheck = () => string | null | undefined
type ControlReset = () => void
type RegisterControlCheck = (check: ControlCheck | null) => void
type RegisterControlReset = (reset: ControlReset | null) => void
type FieldControlBridge = {
  registerCheck: RegisterControlCheck
  registerReset: RegisterControlReset
  setDirty: (dirty: boolean) => void
}

const FieldCheckContext = createContext<FieldControlBridge | null>(null)

/** Internal bridge from `FormField` to controls with unblurred local drafts (e.g. `DateTimeField`). */
export function FormFieldCheckScope<K extends string>({
  registerCheck,
  registerReset,
  setControlError,
  setControlDirty,
  error,
  name,
  children,
}: {
  registerCheck: (name: K, check: ControlCheck | null) => void
  registerReset?: (name: K, reset: ControlReset | null) => void
  setControlError?: (name: K, error: string | null) => void
  setControlDirty?: (name: K, dirty: boolean) => void
  error?: string | null
  name: K
  children: ReactNode
}) {
  const bridge = useMemo<FieldControlBridge>(
    () => ({
      registerCheck: (check) => registerCheck(name, check),
      registerReset: (reset) => registerReset?.(name, reset),
      setDirty: (dirty) => setControlDirty?.(name, dirty),
    }),
    [registerCheck, registerReset, setControlDirty, name]
  )
  useEffect(() => {
    setControlError?.(name, error ?? null)
    return () => setControlError?.(name, null)
  }, [setControlError, name, error])
  return createElement(FieldCheckContext.Provider, { value: bridge }, children)
}

/** Register a synchronous control validator checked by `form.check()` on submit. */
export function useFormFieldCheck(check: ControlCheck) {
  const bridge = useContext(FieldCheckContext)
  const latest = useRef(check)
  useIsomorphicLayoutEffect(() => {
    latest.current = check
  })
  useIsomorphicLayoutEffect(() => {
    if (!bridge) return
    const run: ControlCheck = () => latest.current()
    bridge.registerCheck(run)
    return () => bridge.registerCheck(null)
  }, [bridge])
}

/** Register a synchronous control reset called by `form.undo(name)` before focus moves. */
export function useFormFieldReset(reset: ControlReset) {
  const bridge = useContext(FieldCheckContext)
  const latest = useRef(reset)
  useIsomorphicLayoutEffect(() => {
    latest.current = reset
  })
  useIsomorphicLayoutEffect(() => {
    if (!bridge) return
    const run: ControlReset = () => latest.current()
    bridge.registerReset(run)
    return () => bridge.registerReset(null)
  }, [bridge])
}

/** Report whether a control holds an uncommitted local draft (e.g. unblurred DateTimeField time). */
export function useFormFieldDirty(dirty: boolean) {
  const bridge = useContext(FieldCheckContext)
  useIsomorphicLayoutEffect(() => {
    if (!bridge) return
    bridge.setDirty(dirty)
    return () => bridge.setDirty(false)
  }, [bridge, dirty])
}

/** What a form knows about one value: its name, how to say it, when it is wrong. */
export type FormFieldSpec<V> = {
  /** The field's label, and its name in the bar and the leave question. */
  label: string
  /** A value in words ("4 workers"): what "Was ..." and the change list say. */
  show?: (value: V, role?: "from" | "to") => string
  /** What is wrong with a value, or nothing. Every field's runs on one press of Save. */
  check?: (value: V) => string | null | undefined
}

/** One per value, in the order the page shows them (the bar names them in it). */
export type FormSpec<T> = { [K in keyof T]: FormFieldSpec<T[K]> }

/** Lists compare as sets: picking the same tags in another order is no change. */
function same(a: unknown, b: unknown): boolean {
  return Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((item) => b.includes(item))
    : Object.is(a, b)
}

function say(value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off"
  if (typeof value === "number") return num(value)
  const text = Array.isArray(value) ? value.join(", ") : String(value ?? "")
  return text.trim() || "empty"
}

/**
 * A form's draft (docs: Create and edit). It knows what is saved, what is
 * typed, what differs and what is wrong, so each `FormField` can say so next
 * to itself and the `FormBar` can count it.
 *
 *   const { form, formRef } = useFormState(item, {
 *     name: { label: "Name", check: nameIssue },
 *     timeoutMs: { label: "Timeout", show: (v) => `${num(v)} ms` },
 *   })
 *   <form ref={formRef} noValidate onSubmit={(e) => {
 *     e.preventDefault()
 *     if (!form.check()) return       // marks EVERY wrong field, in one go
 *     try { await save(form.draft) } catch (error) { form.fail(error) }
 *   }}>
 *     <FormGrid left={...} right={...} />
 *     <FormBar form={form}>...</FormBar>
 *
 * - `isNew`: a New page. Nothing is saved yet, so no field says "Was".
 * - `changes`: `{ label, from, to }` for each edited value; their labels go
 *   to `LeaveGuardDialog`, the list itself to a confirm.
 * - `check()`: runs every field's check; `fail(error)`: a refused save (a
 *   422 lands on its fields, the rest in the bar).
 * - `saveAs(next)`: saved, and staying on the page. `discard()`: back to
 *   what is saved.
 */
export function useFormState<T extends object>(
  initial: T,
  fields: FormSpec<T>,
  { isNew = false }: { isNew?: boolean } = {}
) {
  type K = keyof T & string
  const names = Object.keys(fields) as K[]
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [resetSeq, setResetSeq] = useState(0)
  const [checkedFields, setCheckedFields] = useState<K[]>([])
  const [controlErrors, setControlErrors] = useState<Partial<Record<K, string>>>(
    {}
  )
  const [controlDirtyFields, setControlDirtyFields] = useState<
    Partial<Record<K, true>>
  >({})
  const controlChecksRef = useRef<Partial<Record<K, ControlCheck>>>({})
  const controlResetsRef = useRef<Partial<Record<K, ControlReset>>>({})
  const registerCheck = useCallback(
    (name: K, check: ControlCheck | null) => {
      if (check) controlChecksRef.current[name] = check
      else delete controlChecksRef.current[name]
    },
    []
  )
  const registerReset = useCallback(
    (name: K, reset: ControlReset | null) => {
      if (reset) controlResetsRef.current[name] = reset
      else delete controlResetsRef.current[name]
    },
    []
  )
  const setControlError = useCallback((name: K, message: string | null) => {
    setControlErrors((prev) => {
      if (!message) {
        if (!(name in prev)) return prev
        const next = { ...prev }
        delete next[name]
        return next
      }
      if (prev[name] === message) return prev
      return { ...prev, [name]: message }
    })
  }, [])
  const setControlDirty = useCallback((name: K, dirty: boolean) => {
    setControlDirtyFields((prev) => {
      if (Boolean(prev[name]) === dirty) return prev
      if (!dirty) {
        const next = { ...prev }
        delete next[name]
        return next
      }
      return { ...prev, [name]: true }
    })
  }, [])
  const { formRef, errors, otherErrors, refuse, fail, clear, reset } =
    useFormErrors(names)

  // Discard disables its own trigger: hand focus to the save bar's status line
  // after the reset commits instead of letting focus drop to <body>.
  useEffect(() => {
    if (!resetSeq) return
    focusFormBarStatus(formRef.current)
  }, [resetSeq, formRef])

  const resolved = checkedFields.filter(
    (name) =>
      errors[name] &&
      !fields[name].check?.(draft[name]) &&
      !controlErrors[name]
  )
  if (resolved.length > 0) {
    for (const name of resolved) clear(name)
    setCheckedFields((prev) =>
      prev.filter((name) => !resolved.includes(name))
    )
  }

  const inWords = <N extends K>(name: N, value: T[N], role?: "from" | "to") =>
    (fields[name].show ?? say)(value, role)
  const changed = (name: K) => !same(draft[name], saved[name])
  const changes: (Change & { name: K })[] = names
    .filter(changed)
    .map((name) => ({
      name,
      label: fields[name].label,
      from: inWords(name, saved[name], "from"),
      to: inWords(name, draft[name], "to"),
    }))

  const dirtyCount = names.filter(
    (name) => changed(name) || Boolean(controlDirtyFields[name])
  ).length

  const set = <N extends K>(name: N, value: T[N]) => {
    clear(name)
    setCheckedFields((prev) =>
      prev.includes(name) ? prev.filter((k) => k !== name) : prev
    )
    setDraft((prev) => ({ ...prev, [name]: value }))
  }

  const form = {
    fields,
    isNew,
    draft,
    saved,
    resetSeq,
    errors,
    otherErrors,
    changes,
    dirtyCount,
    dirty: dirtyCount > 0 || Object.keys(controlErrors).length > 0,
    /** The wrong fields, in page order. */
    problems: names
      .filter((name) => errors[name] || controlErrors[name])
      .map((name) => ({ name, label: fields[name].label })),
    set,
    undo: (name: K) => {
      controlResetsRef.current[name]?.()
      setControlError(name, null)
      setControlDirty(name, false)
      set(name, saved[name])
    },
    /** The saved value in words when the field was edited; never on a New page. */
    was: (name: K) =>
      !isNew && changed(name) ? inWords(name, saved[name], "from") : null,
    /** False, with every wrong field marked, when something is wrong. */
    check: () => {
      const found: Partial<Record<K, string>> = {}
      const checked: K[] = []
      for (const name of names) {
        const fieldIssue = fields[name].check?.(draft[name])
        const controlIssue = controlChecksRef.current[name]?.()
        const issue = fieldIssue || controlIssue || controlErrors[name]
        if (issue) {
          found[name] = issue
          if (fieldIssue) checked.push(name)
        }
      }
      if (Object.keys(found).length > 0) {
        setCheckedFields(checked)
        refuse(found)
        return false
      }
      setCheckedFields([])
      reset()
      return true
    },
    registerCheck,
    registerReset,
    setControlError,
    setControlDirty,
    refuse: (fields: Partial<Record<K, string>>, other?: string[]) => {
      setCheckedFields([])
      refuse(fields, other)
    },
    fail: (error: unknown) => {
      setCheckedFields([])
      fail(error)
    },
    discard: () => {
      setCheckedFields([])
      setControlErrors({})
      setControlDirtyFields({})
      setDraft(saved)
      setResetSeq((seq) => seq + 1)
      reset()
    },
    saveAs: (next: T) => {
      setCheckedFields([])
      setControlErrors({})
      setControlDirtyFields({})
      setSaved(next)
      setDraft(next)
      reset()
    },
  }
  return { form, formRef }
}

export type FormState<T extends object> = ReturnType<
  typeof useFormState<T>
>["form"]
