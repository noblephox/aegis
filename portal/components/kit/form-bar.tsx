"use client"

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { CircleAlertIcon } from "lucide-react"

import { SignInAgain } from "@/components/kit/sign-in-again"
import { closesItself } from "@/components/ui/popover"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { plural } from "@/lib/format"
import { dismissShellOverlays, hasOpenModalOverlay } from "@/lib/shortcuts"
import { cn } from "@/lib/utils"

const BOTTOM_BAR_SELECTOR =
  "[data-slot=form-bar],[data-slot=bulk-bar][data-state=open]:not([data-variant=inline])"

const MODAL_CONTENT_SELECTOR =
  '[data-slot="dialog-content"],[data-slot="alert-dialog-content"],[data-slot="sheet-content"],[data-slot="drawer-popup"]'

const MODAL_HEADER_SELECTOR =
  '[data-slot="dialog-header"]:not(.sr-only),[data-slot="alert-dialog-header"]:not(.sr-only),[data-slot="sheet-header"]:not(.sr-only),[data-slot="drawer-header"]:not(.sr-only)'

const MODAL_FOOTER_SELECTOR =
  '[data-slot="dialog-footer"],[data-slot="alert-dialog-footer"],[data-slot="sheet-footer"],[data-slot="drawer-footer"]'

const POPOVER_SCROLL_ANCESTOR_SELECTOR =
  '[data-slot="dialog-body"],[data-slot="dialog-scroll"],[data-slot="alert-dialog-body"],[data-slot="alert-dialog-scroll"],[data-slot="sheet-body"],[data-slot="drawer-body"],[data-slot="main-scroll"]'

/**
 * Collision padding for a popover opened above the sticky save bar or a
 * floating bulk bar: its bottom edge stops at the bar's top (plus 8px), so a
 * calendar or menu flips or shifts up instead of covering the bar. When
 * `anchorEl` sits inside a modal Dialog/AlertDialog, background page bars in
 * `#shell-foot` are ignored and the modal's own footer is accounted for when
 * the dialog sits near the viewport bottom.
 */
export function formBarPadding(anchorEl?: Element | null): {
  top: number
  right: number
  bottom: number
  left: number
} {
  if (typeof document === "undefined") {
    return { top: 8, right: 8, bottom: 8, left: 8 }
  }
  const vh = typeof window !== "undefined" ? window.innerHeight : 0
  const modal = anchorEl?.closest<HTMLElement>(MODAL_CONTENT_SELECTOR) ?? null
  if (modal) {
    const footer = modal.querySelector<HTMLElement>(MODAL_FOOTER_SELECTOR)
    if (footer && vh > 0) {
      const rect = footer.getBoundingClientRect()
      if (rect.height > 0 && rect.top > 0 && rect.bottom >= vh - 32) {
        const clearance = Math.ceil(Math.max(rect.height, vh - rect.top))
        return { top: 8, right: 8, bottom: clearance + 8, left: 8 }
      }
    }
    return { top: 8, right: 8, bottom: 8, left: 8 }
  }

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
 * (or enclosing DialogFooter) height changes and closes the popup cleanly when
 * scrolling, resizing, or sidebar reflow pushes its trigger outside the visible
 * scroll viewport instead of leaving an orphaned popup floating over headers,
 * footers, or backdrop.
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
  const fallbackFocusRef = useRef<HTMLElement | null>(null)
  useIsomorphicLayoutEffect(() => {
    onAutoCloseRef.current = onAutoClose
  })

  const resolveAnchorEl = useCallback(() => {
    const anchorCandidate = anchorRef?.current
    const triggerCandidate = triggerRef.current
    return anchorCandidate && anchorCandidate.getBoundingClientRect().width > 0
      ? anchorCandidate
      : (triggerCandidate ?? anchorCandidate ?? null)
  }, [anchorRef, triggerRef])

  const syncOnOpen = useCallback(() => {
    setAutoClosed(false)
    const pad = formBarPadding(resolveAnchorEl())
    setCollisionPadding((prev) =>
      prev.top === pad.top &&
      prev.right === pad.right &&
      prev.bottom === pad.bottom &&
      prev.left === pad.left
        ? prev
        : pad
    )
  }, [resolveAnchorEl])

  const wasOpenRef = useRef(false)
  useIsomorphicLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      syncOnOpen()
    }
    wasOpenRef.current = open
  }, [open, syncOnOpen])

  useEffect(() => {
    if (!open) return
    if (triggerRef.current) closesItself.add(triggerRef.current)
    const anchorEl = resolveAnchorEl()
    if (!anchorEl) return
    const initialRect = anchorEl.getBoundingClientRect()
    const hadVisibleBox = initialRect.width > 0 && initialRect.height > 0
    const modal = anchorEl.closest<HTMLElement>(MODAL_CONTENT_SELECTOR)
    const scrollContainer = anchorEl.closest<HTMLElement>(
      POPOVER_SCROLL_ANCESTOR_SELECTOR
    )
    fallbackFocusRef.current = scrollContainer ?? modal ?? null
    const modalFooter = modal?.querySelector<HTMLElement>(MODAL_FOOTER_SELECTOR)
    const bars = modal
      ? modalFooter
        ? [modalFooter]
        : []
      : Array.from(
          document.querySelectorAll<HTMLElement>(BOTTOM_BAR_SELECTOR)
        ).filter((bar) => !bar.closest("[data-slot=example]"))
    let raf = 0
    const syncLayout = () => {
      const pad = formBarPadding(anchorEl)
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
      if (scrollContainer) {
        const sr = scrollContainer.getBoundingClientRect()
        clipTop = Math.max(clipTop, sr.top)
        clipBottom = Math.min(clipBottom, sr.bottom)
        clipLeft = Math.max(clipLeft, sr.left)
        clipRight = Math.min(clipRight, sr.right)
      }
      if (modal) {
        // Legacy single-scroller dialogs place sticky header/footer inside the
        // scroll container; clip to the visible band between them.
        const isLegacyScroll =
          scrollContainer?.matches(
            '[data-slot="dialog-scroll"],[data-slot="alert-dialog-scroll"]'
          ) ?? false
        if (isLegacyScroll) {
          const header = modal.querySelector<HTMLElement>(MODAL_HEADER_SELECTOR)
          if (header) {
            const hr = header.getBoundingClientRect()
            if (hr.height > 0 && hr.bottom < clipBottom) {
              clipTop = Math.max(clipTop, hr.bottom)
            }
          }
          const footer = modal.querySelector<HTMLElement>(MODAL_FOOTER_SELECTOR)
          if (footer) {
            const fr = footer.getBoundingClientRect()
            if (fr.height > 0 && fr.top > clipTop) {
              clipBottom = Math.min(clipBottom, fr.top)
            }
          }
        }
      } else {
        for (const bar of document.querySelectorAll<HTMLElement>(
          BOTTOM_BAR_SELECTOR
        )) {
          if (bar.closest("[data-slot=example]")) continue
          const br = bar.getBoundingClientRect()
          if (br.height > 0 && br.top > clipTop) {
            clipBottom = Math.min(clipBottom, br.top)
          }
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
      if (scrollContainer) ro.observe(scrollContainer)
      else if (modal) ro.observe(modal)
      else ro.observe(document.documentElement)
      for (const bar of bars) ro.observe(bar)
    }
    scrollContainer?.addEventListener("scroll", schedule, { passive: true })
    window.addEventListener("resize", schedule)
    window.addEventListener("ashy:sidebar-settled", schedule)
    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
      scrollContainer?.removeEventListener("scroll", schedule)
      window.removeEventListener("resize", schedule)
      window.removeEventListener("ashy:sidebar-settled", schedule)
    }
  }, [open, resolveAnchorEl, triggerRef])

  const autoCloseFinalFocus = useCallback(() => {
    const trigger = triggerRef.current
    if (
      trigger &&
      trigger.isConnected &&
      trigger.getBoundingClientRect().width > 0
    ) {
      const scroller = trigger.closest<HTMLElement>(
        POPOVER_SCROLL_ANCESTOR_SELECTOR
      )
      const rect = trigger.getBoundingClientRect()
      const sr = scroller?.getBoundingClientRect()
      const visibleInScroller =
        !sr ||
        (rect.bottom > sr.top &&
          rect.top < sr.bottom &&
          rect.right > sr.left &&
          rect.left < sr.right)
      if (visibleInScroller) {
        trigger.focus({ preventScroll: true })
        return false
      }
    }
    const fallback =
      trigger?.closest<HTMLElement>(POPOVER_SCROLL_ANCESTOR_SELECTOR) ??
      trigger?.closest<HTMLElement>(MODAL_CONTENT_SELECTOR) ??
      (fallbackFocusRef.current?.isConnected ? fallbackFocusRef.current : null)
    fallback?.focus({ preventScroll: true })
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
 * A part of the save bar that belongs to `within` (the form, or any element
 * inside it); without it, of the page's first bar.
 */
function barPart(slot: string, within?: Element | null): HTMLElement | null {
  if (typeof document === "undefined") return null
  const part = `[data-slot=${slot}]`
  const form = within?.closest("form")
  const inModal = Boolean((form ?? within)?.closest(MODAL_CONTENT_SELECTOR))
  const scope = form ?? within ?? document
  // A bar in the shell's footer band sits outside its form: found by the
  // form's id (data-form). Never leak focus to a background page FormBar
  // when called from inside a modal or a specific form.
  return (
    scope.querySelector<HTMLElement>(part) ??
    (form?.id
      ? document.querySelector<HTMLElement>(
          `[data-slot=form-bar][data-form="${CSS.escape(form.id)}"] ${part}`
        )
      : null) ??
    (inModal || form ? null : document.querySelector<HTMLElement>(part))
  )
}

/**
 * Focus rule (docs/DESIGN_GUIDELINES.md §5): an action that removes or disables its own
 * trigger (Save, Discard, a 422 with nothing to point at) moves focus
 * somewhere defined. In an editor that is the first invalid field, else the
 * bar's reason (`focusFormBarErrors`), else its status line, which says what
 * just happened.
 */
export function focusFormBarStatus(within?: Element | null) {
  barPart("form-bar-status", within)?.focus({ preventScroll: true })
}

/** Focuses the save bar's red reason; false when it shows none. */
export function focusFormBarErrors(within?: Element | null): boolean {
  const errors = barPart("form-bar-errors", within)
  errors?.focus({ preventScroll: true })
  return Boolean(errors)
}

/** The next try takes the reason away: focus on it moves to the status line. */
function keepErrorsFocus(errors: HTMLElement | null) {
  const bar = errors?.closest("[data-slot=form-bar]")
  return () => {
    if (!errors?.contains(document.activeElement)) return
    // Once it is really gone: Strict Mode also runs this on a list that stays.
    queueMicrotask(() => {
      if (!errors.isConnected) focusFormBarStatus(bar)
    })
  }
}

/** Scrolls to a `<Field>` and puts the cursor in its control. */
export function focusField(field: HTMLElement | null | undefined) {
  if (!field) return
  const control =
    field.querySelector<HTMLElement>(
      "[aria-invalid=true]:not(:disabled,[aria-hidden=true],[role=radiogroup],[role=radio])"
    ) ??
    field.querySelector<HTMLElement>(
      '[role=radio][aria-invalid=true][tabindex="0"]:not([aria-disabled=true]),[role=radio][aria-invalid=true][aria-checked="true"]:not([aria-disabled=true])'
    ) ??
    field.querySelector<HTMLElement>(
      "[role=radio][aria-invalid=true]:not([aria-disabled=true])"
    ) ??
    field.querySelector<HTMLElement>(
      'input:not([type=hidden],[aria-hidden=true],:disabled),textarea:not(:disabled),[contenteditable=true],[role=switch]:not([aria-disabled=true]),[role=checkbox]:not([aria-disabled=true]),[role=radio][tabindex="0"]:not([aria-disabled=true]),[role=radio][aria-checked="true"]:not([aria-disabled=true]),button:not(:disabled,[data-slot=field-undo],[data-slot=number-field-decrement],[data-slot=number-field-increment])'
    ) ??
    field.querySelector<HTMLElement>(
      "[role=radio]:not([aria-disabled=true])"
    )
  field.scrollIntoView({ block: "center" })
  control?.focus({ preventScroll: true })
}

/** ⌘S / Ctrl+S, no other modifier. */
export function isSaveChord(event: KeyboardEvent) {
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
      <span className="flex items-start gap-1.5 text-danger-fg">
        <CircleAlertIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 pointer-coarse:mt-3"
        />
        <span className="min-w-0 pointer-coarse:flex pointer-coarse:flex-wrap pointer-coarse:items-center pointer-coarse:gap-2">
          <span>{`${plural(problems.length, "field")} to fix: `}</span>
          {problems.map((problem, index) => (
            <Fragment key={problem.name}>
              {index > 0 ? (
                <span className="pointer-coarse:hidden">, </span>
              ) : null}
              <button
                type="button"
                data-form-jump={problem.name}
                className="touch-hit relative cursor-pointer rounded-sm transition-[color,box-shadow] duration-150 ease-out outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo pointer-coarse:inline-flex pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:items-center pointer-coarse:justify-center pointer-coarse:rounded-md pointer-coarse:border pointer-coarse:border-danger-edge pointer-coarse:bg-danger-bg pointer-coarse:px-2.5"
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
  return plural(changeCount, "change")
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
 *   one line each, above the row; a refused save focuses them.
 * - The status line is focusable from code (`focusFormBarStatus`).
 * - ⌘S / Ctrl+S presses the bar's submit button (`type="submit"`, inside
 *   the bar's `<form>`) when it is enabled; never inside a code editor or
 *   a dialog. The browser's "Save page" never opens while a bar is shown.
 * - `contentClassName` caps the row to the form's column (`max-w-3xl`), so
 *   Save sits under the fields' right edge; the bar itself spans the page.
 */
const activeFormBars = new Map<symbol, number>()

function syncFormBarHeight() {
  if (typeof document === "undefined") return
  if (activeFormBars.size === 0) {
    delete document.body.dataset.hasFormBar
    document.body.style.removeProperty("--form-bar-h")
    return
  }
  document.body.dataset.hasFormBar = "true"
  let maxHeight = 0
  for (const height of activeFormBars.values()) {
    if (height > maxHeight) maxHeight = height
  }
  if (maxHeight > 0) {
    document.body.style.setProperty("--form-bar-h", `${maxHeight}px`)
  } else {
    document.body.style.removeProperty("--form-bar-h")
  }
}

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

  // Toggle body[data-has-form-bar] and publish live --form-bar-h only for
  // shell-band FormBars (never inline docs <Example> blocks) so sticky asides,
  // BulkBar, and toasts track the real height even when FormBar wraps or shows
  // server errors.
  useIsomorphicLayoutEffect(() => {
    if (!band) return
    const token = Symbol("form-bar")
    const barEl = ref.current
    const updateHeight = () => {
      const next = barEl ? Math.ceil(barEl.offsetHeight) : 0
      if (activeFormBars.get(token) === next) return
      activeFormBars.set(token, next)
      syncFormBarHeight()
    }
    activeFormBars.set(token, barEl ? Math.ceil(barEl.offsetHeight) : 0)
    syncFormBarHeight()
    let observer: ResizeObserver | undefined
    if (barEl && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateHeight)
      observer.observe(barEl)
    }
    return () => {
      observer?.disconnect()
      activeFormBars.delete(token)
      syncFormBarHeight()
    }
  }, [band])

  // Move to the shell's footer band once mounted (before paint, so the
  // server's in-place bar is replaced without a visible jump).
  useIsomorphicLayoutEffect(() => {
    const at = anchor.current
    const slot = document.getElementById("shell-foot")
    const form = at?.closest("form")
    if (
      !at ||
      !slot ||
      !form ||
      at.closest("[data-slot=example]") ||
      at.closest(MODAL_CONTENT_SELECTOR) ||
      at.closest('[role="dialog"],[role="alertdialog"]')
    )
      return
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
        "flex min-h-(--shell-foot-h) flex-col justify-center border-t border-shell-line bg-shell-bar py-2.5",
        band && "pb-[calc(0.625rem+env(safe-area-inset-bottom))]",
        !band &&
          "sticky bottom-0 z-10 mt-auto -mx-(--page-px) -mb-(--page-px) px-(--page-px) [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:absolute [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:inset-x-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:bottom-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:mx-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:mb-0 [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:px-0",
        className
      )}
    >
      {/* In the band: match PAGE_CONTAINER's max-width + inner padding so Save
          lines up with page content at every viewport width including >96rem
          (its right margin counts the scrollbar's lane, so none here). */}
      <div
        className={cn(
          band
            ? "mx-auto w-full max-w-[96rem] px-(--page-px)"
            : "[[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:mx-auto [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:w-full [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:max-w-[96rem] [[data-slot=sidebar-inset]_&:not([data-slot=example]_*)]:px-(--page-px)"
        )}
      >
        <div className={cn("grid gap-2", contentClassName)}>
          {errors?.length ? (
            // The alert is inside what takes focus, not the same element, so a
            // screen reader says the reason once.
            <div
              ref={keepErrorsFocus}
              data-slot="form-bar-errors"
              tabIndex={-1}
              className="-mx-1 -my-0.5 flex animate-in flex-wrap items-center gap-x-3 gap-y-2 justify-self-start rounded-sm px-1 py-0.5 duration-150 ease-out outline-none fade-in-0 slide-in-from-bottom-1 focus-visible:ring-3 focus-visible:ring-halo motion-reduce:animate-none"
            >
              <ul
                role="alert"
                className="grid gap-1 text-xs leading-normal text-danger-fg"
              >
                {errors.map((line) => (
                  <li key={line} className="flex items-start gap-1.5">
                    <CircleAlertIcon
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0"
                    />
                    <span className="min-w-0 break-words">{line}</span>
                  </li>
                ))}
              </ul>
              <SignInAgain reasons={errors} />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:gap-x-3">
            <p
              data-slot="form-bar-status"
              tabIndex={-1}
              className={cn(
                "group/status min-w-0 text-xs leading-normal text-muted-foreground tabular-nums outline-none sm:flex-[1_1_14rem] empty:sr-only",
                Boolean(status) && "max-sm:basis-full"
              )}
              aria-live="polite"
            >
              {status ? (
                <span
                  key={statusKey}
                  className={cn(
                    // The line is as wide as the bar; its focus ring hugs the words.
                    "-mx-1 -my-0.5 block w-fit rounded-sm px-1 py-0.5 transition-[color,box-shadow] duration-150 ease-out group-focus-visible/status:ring-2 group-focus-visible/status:ring-ring",
                    statusAnim.animate &&
                      "animate-in duration-150 ease-out fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
                  )}
                >
                  {status}
                </span>
              ) : null}
            </p>
            {extra}
            <div
              data-slot="form-bar-actions"
              className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 pointer-coarse:[&_:is(button,[data-slot=button]):not([data-size^=icon]):not([class~=size-6]):not([class~=size-7]):not([class~=size-8]):not([class~=size-9])]:px-4"
            >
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
