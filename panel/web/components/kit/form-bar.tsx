"use client"

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { CircleAlertIcon } from "lucide-react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { dismissShellOverlays, hasOpenModalOverlay } from "@/lib/shortcuts"
import { cn } from "@/lib/utils"

const BOTTOM_BAR_SELECTOR =
  "[data-slot=form-bar],[data-slot=bulk-bar][data-state=open]:not([data-variant=inline])"

/**
 * Collision padding for a popover opened above the sticky save bar or a
 * floating bulk bar: its bottom edge stops at the bar's top (plus 8px), so a
 * calendar or menu flips or shifts up instead of covering the bar. Measured
 * when `open` turns true; 8px all round when there is no bar.
 */
export function formBarPadding(): {
  top: number
  right: number
  bottom: number
  left: number
} {
  if (typeof document === "undefined") {
    return { top: 8, right: 8, bottom: 8, left: 8 }
  }
  const vh = typeof window !== "undefined" ? window.innerHeight : 0
  let clearance = 0
  for (const bar of document.querySelectorAll<HTMLElement>(
    BOTTOM_BAR_SELECTOR
  )) {
    if (bar.closest("[data-slot=example]")) continue
    const rect = bar.getBoundingClientRect()
    if (rect.height <= 0) continue
    // Floating bars (e.g. BulkBar at bottom-4 = 16px or bottom-3 = 12px) sit
    // above the viewport bottom; measure from the bar's top to the viewport
    // bottom so popups clear the bar by 8px instead of overlapping its top.
    const fromViewportBottom =
      vh > 0 && rect.top > 0 && rect.bottom <= vh + 1
        ? vh - rect.top
        : rect.height
    clearance = Math.max(
      clearance,
      Math.ceil(Math.max(rect.height, fromViewportBottom))
    )
  }
  return { top: 8, right: 8, bottom: clearance + 8, left: 8 }
}

/**
 * Keeps form popover/listbox `collisionPadding` in step with FormBar / BulkBar
 * height changes (e.g. mobile wrap) and closes the popup cleanly when a resize
 * or sidebar reflow pushes its trigger outside the visible scroll viewport
 * instead of leaving an orphaned popup floating over unrelated content.
 */
export function useFormPopoverLayout({
  open,
  onAutoClose,
  triggerRef,
  anchorRef,
}: {
  open: boolean
  onAutoClose: () => void
  triggerRef: React.RefObject<HTMLElement | null>
  anchorRef?: React.RefObject<HTMLElement | null>
}) {
  const [collisionPadding, setCollisionPadding] = useState<{
    top: number
    right: number
    bottom: number
    left: number
  }>({ top: 8, right: 8, bottom: 8, left: 8 })
  const [autoClosed, setAutoClosed] = useState(false)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setAutoClosed(false)
  }
  const onAutoCloseRef = useRef(onAutoClose)
  useIsomorphicLayoutEffect(() => {
    onAutoCloseRef.current = onAutoClose
  })

  const syncOnOpen = useCallback(() => {
    setAutoClosed(false)
    const pad = formBarPadding()
    setCollisionPadding((prev) =>
      prev.top === pad.top &&
      prev.right === pad.right &&
      prev.bottom === pad.bottom &&
      prev.left === pad.left
        ? prev
        : pad
    )
  }, [])

  useEffect(() => {
    if (!open) return
    const anchorCandidate = anchorRef?.current
    const triggerCandidate = triggerRef.current
    const anchorEl =
      anchorCandidate && anchorCandidate.getBoundingClientRect().width > 0
        ? anchorCandidate
        : (triggerCandidate ?? anchorCandidate ?? null)
    if (!anchorEl) return
    const initialRect = anchorEl.getBoundingClientRect()
    const hadVisibleBox = initialRect.width > 0 && initialRect.height > 0
    const main = anchorEl.closest<HTMLElement>('[data-slot="main-scroll"]')
    const bars = Array.from(
      document.querySelectorAll<HTMLElement>(BOTTOM_BAR_SELECTOR)
    ).filter((bar) => !bar.closest("[data-slot=example]"))
    let raf = 0
    const syncLayout = () => {
      const pad = formBarPadding()
      setCollisionPadding((prev) =>
        prev.top === pad.top &&
        prev.right === pad.right &&
        prev.bottom === pad.bottom &&
        prev.left === pad.left
          ? prev
          : pad
      )
      if (!hadVisibleBox) return
      const rect = anchorEl.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setAutoClosed(true)
        onAutoCloseRef.current()
        return
      }
      let clipTop = 0
      let clipBottom = window.innerHeight
      let clipLeft = 0
      let clipRight = window.innerWidth
      if (main) {
        const mr = main.getBoundingClientRect()
        clipTop = Math.max(clipTop, mr.top)
        clipBottom = Math.min(clipBottom, mr.bottom)
        clipLeft = Math.max(clipLeft, mr.left)
        clipRight = Math.min(clipRight, mr.right)
      }
      for (const bar of document.querySelectorAll<HTMLElement>(
        BOTTOM_BAR_SELECTOR
      )) {
        if (bar.closest("[data-slot=example]")) continue
        const br = bar.getBoundingClientRect()
        if (br.height > 0 && br.top > clipTop) {
          clipBottom = Math.min(clipBottom, br.top)
        }
      }
      if (
        rect.bottom <= clipTop ||
        rect.top >= clipBottom ||
        rect.right <= clipLeft ||
        rect.left >= clipRight
      ) {
        setAutoClosed(true)
        onAutoCloseRef.current()
      }
    }
    const schedule = () => {
      window.cancelAnimationFrame(raf)
      raf = window.requestAnimationFrame(syncLayout)
    }
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null
    if (ro) {
      if (main) ro.observe(main)
      else ro.observe(document.documentElement)
      for (const bar of bars) ro.observe(bar)
    }
    window.addEventListener("resize", schedule)
    window.addEventListener("ashy:sidebar-settled", schedule)
    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener("resize", schedule)
      window.removeEventListener("ashy:sidebar-settled", schedule)
    }
  }, [open, triggerRef, anchorRef])

  const autoCloseFinalFocus = useCallback(() => {
    const trigger = triggerRef.current
    if (
      trigger &&
      trigger.isConnected &&
      trigger.getBoundingClientRect().width > 0
    ) {
      trigger.focus({ preventScroll: true })
      return false
    }
    const main = trigger?.closest<HTMLElement>('[data-slot="main-scroll"]')
    main?.focus({ preventScroll: true })
    return false
  }, [triggerRef])

  // Only pass a custom `finalFocus` function when auto-closing on reflow so
  // Base UI's FloatingFocusManager keeps `hasExplicitReturnFocus = false` for
  // normal closes and does not steal focus from a newly clicked sibling popup.
  return {
    collisionPadding,
    syncOnOpen,
    finalFocus: autoClosed ? autoCloseFinalFocus : undefined,
  }
}

/**
 * Focus rule (docs/DESIGN_GUIDELINES.md §12): an action that removes or disables its own
 * trigger (Save, Discard, a 422 with nothing to point at) moves focus
 * somewhere defined. In an editor that is the first invalid field, else the
 * save bar's status line, which says what just happened. `within` is the
 * form (or any element inside it); without it, the page's first bar.
 */
export function focusFormBarStatus(within?: Element | null) {
  if (typeof document === "undefined") return
  const form = within?.closest("form")
  const scope = form ?? within ?? document
  // A bar in the shell's footer band sits outside its form: found by the
  // form's id (data-form).
  const status =
    scope.querySelector<HTMLElement>("[data-slot=form-bar-status]") ??
    (form?.id
      ? document.querySelector<HTMLElement>(
          `[data-slot=form-bar][data-form="${CSS.escape(form.id)}"] [data-slot=form-bar-status]`
        )
      : null) ??
    document.querySelector<HTMLElement>("[data-slot=form-bar-status]")
  status?.focus({ preventScroll: true })
}

/** Scrolls to a `<Field>` and puts the cursor in its control. */
export function focusField(field: HTMLElement | null | undefined) {
  if (!field) return
  const control =
    field.querySelector<HTMLElement>(
      "[aria-invalid=true]:not(:disabled,[aria-hidden=true])"
    ) ??
    field.querySelector<HTMLElement>(
      "input:not([type=hidden],[aria-hidden=true],:disabled),textarea:not(:disabled),[contenteditable=true],[role=switch]:not([aria-disabled=true]),[role=checkbox]:not([aria-disabled=true]),button:not(:disabled,[data-slot=field-undo],[data-slot=number-field-decrement],[data-slot=number-field-increment])"
    )
  field.scrollIntoView({ block: "center" })
  control?.focus({ preventScroll: true })
}

/** ⌘S / Ctrl+S, no other modifier. */
function isSaveChord(event: KeyboardEvent) {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "s"
  )
}

/** A bar's form: its ancestor, or (in the shell's footer band) by id. */
function formOf(bar: HTMLElement): HTMLFormElement | null {
  const id = bar.dataset.form
  const byId = id ? document.getElementById(id) : null
  return bar.closest("form") ?? (byId instanceof HTMLFormElement ? byId : null)
}

/**
 * The bar ⌘S acts on: the one whose form holds the focus (or which holds it
 * itself), else the only visible bar on the page (a docs page with several
 * examples: none).
 */
function targetBar(from: EventTarget | null): HTMLElement | null {
  const bars = Array.from(
    document.querySelectorAll<HTMLElement>("[data-slot=form-bar]")
  )
  const el = from instanceof Element ? from : null
  const own = bars.find(
    (bar) => el && (bar.contains(el) || formOf(bar)?.contains(el))
  )
  if (own) return own
  const visible = bars.filter((bar) => bar.getClientRects().length > 0)
  return visible.length === 1 ? visible[0] : null
}

/** What the bar reads of a `useFormState` form. */
export type FormBarState = {
  isNew: boolean
  changes: readonly unknown[]
  dirtyCount?: number
  problems: readonly { name: string; label: string }[]
  otherErrors: readonly string[]
}

/** "3 changes", or "2 fields to fix: Name, Timeout", each name a way to its field. */
function FormStatus({ form }: { form: FormBarState }) {
  const { problems, changes, isNew } = form
  if (problems.length > 0)
    return (
      <span className="flex items-start gap-1.5 text-danger-label">
        <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0">
          {problems.length === 1
            ? "1 field to fix: "
            : `${problems.length} fields to fix: `}
          {problems.map((problem, index) => (
            <Fragment key={problem.name}>
              {index > 0 ? ", " : null}
              <button
                type="button"
                data-form-jump={problem.name}
                className="touch-hit relative cursor-pointer rounded-sm transition-[color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo"
                onClick={(event) => {
                  const bar = event.currentTarget.closest<HTMLElement>(
                    "[data-slot=form-bar]"
                  )
                  focusField(
                    bar &&
                      formOf(bar)?.querySelector<HTMLElement>(
                        `[data-slot=field][data-name="${CSS.escape(problem.name)}"]`
                      )
                  )
                }}
              >
                {problem.label}
              </button>
            </Fragment>
          ))}
        </span>
      </span>
    )
  const changeCount = Math.max(changes.length, form.dirtyCount ?? 0)
  if (isNew) return changeCount > 0 ? "Not created yet" : "Nothing filled in yet"
  if (changeCount === 0) return "No changes yet"
  return changeCount === 1 ? "1 change" : `${changeCount} changes`
}

/**
 * The editors' save bar (docs/DESIGN_GUIDELINES.md §7): in the shell's footer band, under
 * the scrolling page (AppShell's `#shell-foot`), so the primary action and
 * the reason it is disabled stay in view, the page bounces under it and its
 * scrollbar ends above it. Its buttons still belong to the form (`form`
 * attribute), so Enter, ⌘S and clicks submit as usual. Outside an AppShell,
 * or in a docs example frame, it stays where it is, sticky at the bottom. Status left, an optional field, then the buttons (Discard /
 * Cancel outline, then the primary). Always rendered, so nothing jumps when
 * the draft gets dirty. Every editor, create form and settings page ends
 * with it, at every width.
 *
 * - Render it inside the `<form>` (anywhere: it moves to the band).
 * - Phones: the status (often the reason Save is disabled) gets its own
 *   full line above the buttons; it is never ellipsized. Touch screens get
 *   40px buttons.
 * - `form`: the page's `useFormState`. The status line is then the bar's own:
 *   "No changes yet", "3 changes", or after a refused save "2 fields to fix:
 *   Name, Timeout", each name a way to its field.
 * - `errors`: what the server said that no field can show (the `other`
 *   of `fieldErrors(error, fields)`, or `otherErrors` of `useFormErrors`),
 *   one line each, above the row.
 * - The status line is focusable from code (`focusFormBarStatus`).
 * - ⌘S / Ctrl+S presses the bar's submit button (`type="submit"`, inside
 *   the bar's `<form>`) when it is enabled; never inside a code editor or
 *   a dialog. The browser's "Save page" never opens while a bar is shown.
 * - `contentClassName` caps the row to the form's column (`max-w-3xl`), so
 *   Save sits under the fields' right edge; the bar itself spans the page.
 */
let mountedFormBars = 0

function formStatusKey(
  form: FormBarState | undefined,
  status: React.ReactNode,
  hasCustomStatus: boolean
): string {
  if (!hasCustomStatus && form) {
    if (form.problems.length > 0) {
      return `problems:${form.problems.map((p) => p.name).join(",")}`
    }
    const changeCount = Math.max(form.changes.length, form.dirtyCount ?? 0)
    if (form.isNew) return changeCount > 0 ? "new-dirty" : "new-clean"
    return changeCount === 0 ? "clean" : `changes:${changeCount}`
  }
  if (typeof status === "string" || typeof status === "number") {
    return `custom:${status}`
  }
  return status ? "custom-node" : "empty"
}

export function FormBar({
  form,
  status: statusProp,
  errors = form?.otherErrors,
  extra,
  children,
  className,
  contentClassName,
}: {
  /** The page's form (`useFormState`): the bar counts its changes and names its wrong fields. */
  form?: FormBarState
  /** The status line, for a bar with no `form`. */
  status?: React.ReactNode
  /** Server messages no field shows, one line each. */
  errors?: readonly string[]
  extra?: React.ReactNode
  children: React.ReactNode
  className?: string
  contentClassName?: string
}) {
  const hasCustomStatus = statusProp !== undefined
  const status = hasCustomStatus
    ? statusProp
    : form
      ? <FormStatus form={form} />
      : null
  const statusKey = formStatusKey(form, status, hasCustomStatus)
  const [statusAnim, setStatusAnim] = useState<{
    key: string
    animate: boolean
  }>({ key: statusKey, animate: false })
  if (statusAnim.key !== statusKey) {
    setStatusAnim({ key: statusKey, animate: true })
  }

  const ref = useRef<HTMLDivElement>(null)
  // Where the bar is rendered from: inside its form.
  const anchor = useRef<HTMLSpanElement>(null)
  const fallbackId = useId()
  const [band, setBand] = useState<HTMLElement | null>(null)
  const [formId, setFormId] = useState<string | undefined>()

  // Toggle body[data-has-form-bar] only for shell-band FormBars (never inline
  // docs <Example> blocks) so body:has() is unnecessary and toasts clear the band.
  useIsomorphicLayoutEffect(() => {
    if (!band) return
    mountedFormBars += 1
    document.body.dataset.hasFormBar = "true"
    return () => {
      mountedFormBars = Math.max(0, mountedFormBars - 1)
      if (mountedFormBars === 0) delete document.body.dataset.hasFormBar
    }
  }, [band])

  // Move to the shell's footer band once mounted (before paint, so the
  // server's in-place bar is replaced without a visible jump).
  useIsomorphicLayoutEffect(() => {
    const at = anchor.current
    const slot = document.getElementById("shell-foot")
    const form = at?.closest("form")
    if (!at || !slot || !form || at.closest("[data-slot=example]")) return
    if (!form.id) form.id = `form-${fallbackId.replace(/[^\w-]/g, "")}`
    setFormId(form.id)
    setBand(slot)
  }, [fallbackId])

  // Out of its form, every button in the bar is tied back to it.
  useIsomorphicLayoutEffect(() => {
    if (!formId) return
    for (const button of ref.current?.querySelectorAll("button") ?? []) {
      if (button.getAttribute("form") !== formId)
        button.setAttribute("form", formId)
    }
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSaveChord(event) || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      // A code editor with its own onSave keeps Cmd+S; a modal overlay is a different task.
      if (
        target?.closest("[data-code-editor-save]") ||
        hasOpenModalOverlay()
      )
        return
      const bar = targetBar(target)
      // Several bars listen; only the target's own one acts.
      if (!bar || bar !== ref.current) return
      event.preventDefault()
      const submit = bar.querySelector<HTMLButtonElement>("button[type=submit]")
      const form = formOf(bar)
      if (form?.closest('[data-route-phase="holding"]')) return
      dismissShellOverlays("save")
      if (
        !submit ||
        !form ||
        submit.disabled ||
        submit.getAttribute("aria-disabled") === "true"
      ) {
        // Nothing to save: say why (the status line).
        focusFormBarStatus(bar)
        return
      }
      form.requestSubmit(submit)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  const bar = (
    <div
      ref={ref}
      data-slot="form-bar"
      data-form={band ? formId : undefined}
      // Off-row badges (the "v2 draft" tag next to the status) are regular.
      data-badge-size="regular"
      className={cn(
        "flex min-h-(--shell-foot-h) flex-col justify-center border-t border-shell-line bg-shell-bar py-1 max-sm:py-2",
        !band &&
          "sticky bottom-0 z-10 mt-auto -mx-4 px-4 sm:-mx-6 sm:px-6 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:absolute [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:inset-x-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:bottom-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:mx-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:px-0",
        className
      )}
    >
      {/* In the band: match PAGE_CONTAINER's max-width + inner padding so Save
          lines up with page content at every viewport width including >96rem
          (its right margin counts the scrollbar's lane, so none here). */}
      <div
        className={cn(
          band
            ? "mx-auto w-full max-w-[96rem] px-4 sm:px-6"
            : "[[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:mx-auto [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:w-full [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:max-w-[96rem] [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:px-4 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:sm:px-6"
        )}
      >
        <div className={cn("grid gap-2", contentClassName)}>
          {errors?.length ? (
            <ul
              role="alert"
              className="grid animate-in gap-1 text-xs text-danger-label duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
            >
              {errors.map((line) => (
                <li key={line} className="flex items-start gap-1.5">
                  <CircleAlertIcon
                    aria-hidden
                    className="mt-px size-3.5 shrink-0"
                  />
                  <span className="min-w-0 break-words">{line}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:gap-x-3">
            <p
              data-slot="form-bar-status"
              tabIndex={-1}
              className="min-w-0 rounded-sm text-xs text-muted-foreground transition-[color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-3 focus-visible:ring-halo max-sm:basis-full sm:flex-[1_1_14rem]"
              aria-live="polite"
            >
              {status ? (
                <span
                  key={statusKey}
                  className={cn(
                    "block",
                    statusAnim.animate &&
                      "animate-in duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
                  )}
                >
                  {status}
                </span>
              ) : null}
            </p>
            {extra}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 pointer-coarse:*:data-[slot=button]:h-10 pointer-coarse:*:data-[slot=button]:px-4">
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <span ref={anchor} hidden />
      {band ? createPortal(bar, band) : bar}
    </>
  )
}
