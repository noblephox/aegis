"use client"

import { useEffect, useId, useRef, useState } from "react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { tableHome } from "@/components/kit/bulk-bar"
import { CopyButton } from "@/components/kit/copy-button"
import { DialogError, focusFirstError } from "@/components/kit/form-errors"
import { ApiError, errorReason } from "@/lib/api"
import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"
import { cn } from "@/lib/utils"

/**
 * Confirmation for destructive or hard-to-undo actions.
 *
 * - The confirm button repeats the verb ("Delete pool"), never "OK".
 * - `typeToConfirm` asks for the resource name (or a bulk phrase) when the
 *   blast radius is large. The match ignores case and spaces at the ends;
 *   a confirm that doesn't match says why instead of doing nothing.
 * - The dialog stays open and busy while `onConfirm` runs. It closes on
 *   success; if `onConfirm` throws, the error is shown inside the dialog and
 *   the operator can retry or cancel. Toast the success in `onConfirm`. A
 *   write that got no answer (ApiError.outcomeUnknown) can't be retried from
 *   the same dialog: it may have been done, so the operator closes and looks.
 * - On close focus returns to the element that opened it (for a menu's item,
 *   the menu's button); when that is gone (a BulkBar that unmounted on
 *   success), to `returnFocus()` (the table: `tableHome`), never to <body>.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  action,
  cancel = "Cancel",
  typeToConfirm,
  destructive = true,
  onConfirm,
  className,
  initialFocus,
  returnFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: React.ReactNode
  /** The button label: "Delete pool", "Regenerate token". */
  action: string
  /** The other button, where "Cancel" would be ambiguous: "Keep editing". */
  cancel?: string
  typeToConfirm?: string
  destructive?: boolean
  onConfirm: () => Promise<void> | void
  /** On the dialog box, e.g. `sm:max-w-md` for a confirm that lists changes. */
  className?: string
  /** First focus when the description holds the field to fill (Link baseline's input). */
  initialFocus?: React.RefObject<HTMLElement | null>
  /** Where focus goes on close when the opener is gone or disabled. */
  returnFocus?: () => HTMLElement | null | undefined
}) {
  const inputId = useId()
  // First focus: the type-to-confirm box, else Cancel for a destructive
  // confirm (Enter must not destroy), else the confirm button. Never a
  // button that happens to sit in the description.
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState("")
  const [error, setError] = useState<string | null>(null)
  // the last try's outcome is unknown (ApiError.outcomeUnknown): confirm stays off
  // until the dialog is closed and opened again, after a look at the current state
  const [stuck, setStuck] = useState(false)
  // Shown once a confirm was refused, or the text is as long as the phrase.
  const [refused, setRefused] = useState(false)
  // Snapshot once when `open` transitions false -> true so closing animations
  // keep the last copy if the parent clears its target state, while live props
  // and controlled inputs inside `description` update smoothly while open.
  const [wasOpen, setWasOpen] = useState(open)
  const [shown, setShown] = useState({
    title,
    description,
    action,
    typeToConfirm,
  })
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setShown({ title, description, action, typeToConfirm })
      setBusy(false)
      setTyped("")
      setError(null)
      setRefused(false)
      setStuck(false)
    }
  }
  const activeShown = open
    ? { title, description, action, typeToConfirm }
    : shown
  const phrase = activeShown.typeToConfirm
  const firstFocus =
    initialFocus ??
    (phrase !== undefined ? inputRef : destructive ? cancelRef : confirmRef)
  const blocked = phrase !== undefined && !confirmPhraseMatches(typed, phrase)
  const mismatch =
    blocked && (refused || typed.trim().length >= phrase.trim().length)

  // The opener, read before the dialog takes focus (its focus move waits
  // a frame): Base UI returns focus there, unless it is gone. A menu's item is
  // gone by then: its menu's button stands for it.
  const opener = useRef<HTMLElement | null>(null)
  const openerHome = useRef<HTMLElement | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (!open) return
    const active = document.activeElement
    const menuButton = active
      ?.closest("[role=menu]")
      ?.getAttribute("aria-labelledby")
    const from = menuButton ? document.getElementById(menuButton) : active
    opener.current = from instanceof HTMLElement ? from : null
    openerHome.current = opener.current ? tableHome(opener.current) : null
  }, [open])
  const finalFocus = () => {
    const el = opener.current
    const usable =
      el &&
      el.isConnected &&
      el !== document.body &&
      !el.matches(":disabled") &&
      !el.closest("[inert]") &&
      el.getClientRects().length > 0
    if (usable) return el
    const home =
      openerHome.current &&
      openerHome.current.isConnected &&
      openerHome.current.getClientRects().length > 0
        ? openerHome.current
        : tableHome(el)
    const barSelect = el
      ?.closest<HTMLElement>('[data-slot="bulk-bar"]:not([inert])')
      ?.querySelector<HTMLElement>(
        '[data-slot="bulk-select"]:not(:disabled):not([inert])'
      )
    const fallback = returnFocus?.() ?? home ?? barSelect
    if (!fallback) return true
    // Focused here, not returned: Base UI would move to its first tabbable
    // child (a header checkbox) instead of the element itself. Only if nothing
    // has it by then: a dialog closing under this one hands it to its opener.
    setTimeout(() => {
      const active = document.activeElement
      if (active && active !== document.body) return
      fallback.focus({ preventScroll: true })
    }, 0)
    return false
  }

  // After the render that shows the reason: in a low window it is below the fold.
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (error) focusFirstError(formRef.current)
  }, [error])

  async function confirm(event?: React.FormEvent) {
    event?.preventDefault()
    // The dialog is portaled out of the DOM, but React passes events up the
    // component tree: rendered inside a <form> (an editor's leave guard), this
    // submit would also submit that form, saving what "Discard" throws away.
    event?.stopPropagation()
    if (busy || stuck) return
    if (blocked) {
      setRefused(true)
      inputRef.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await withMinDuration(() => onConfirm(), MIN_ACTION_MS)
      // Keep `busy` true while the dialog animates closed; reset in onOpenChangeComplete.
      onOpenChange(false)
    } catch (caught) {
      // A write that got no answer may have been done: no blind retry from here
      if (caught instanceof ApiError && caught.outcomeUnknown) setStuck(true)
      setError(errorReason(caught, "Could not do that. Try again."))
      setBusy(false)
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        onOpenChange(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setBusy(false)
          setTyped("")
          setError(null)
          setRefused(false)
          setStuck(false)
        }
      }}
    >
      <AlertDialogContent
        initialFocus={firstFocus}
        finalFocus={finalFocus}
        className={className}
      >
        {/* A form, so Enter in the type-to-confirm box confirms. */}
        <form ref={formRef} onSubmit={confirm} className="contents">
          {/* Left-aligned at every width (the list under it is). Title stays
              pinned while AlertDialogBody owns the single scroll region, so a
              long list of changes never pushes Cancel / the action off screen. */}
          <AlertDialogHeader>
            <AlertDialogTitle>{activeShown.title}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogBody data-badge-size="regular">
            <AlertDialogDescription render={<div />}>
              {activeShown.description}
            </AlertDialogDescription>
            {phrase !== undefined ? (
              // The label on its own line, the name as a mono block that
              // breaks anywhere: a 60-character name never wraps mid-sentence.
              <Field data-invalid={mismatch || undefined} className="min-w-0">
                <FieldLabel htmlFor={inputId} className="font-normal">
                  Type this to confirm:
                </FieldLabel>
                {/* The phrase reads like the field under it: the input's font
                    size and padding, a copy button at its end, and a clear
                    gap before the input, so "what to type" and "where" never
                    blur into one block. */}
                <div className="mb-1.5 flex min-h-8 items-center gap-1 rounded-lg border border-transparent bg-control-readonly pr-1 pl-2.5 text-foreground">
                  <code
                    id={`${inputId}-name`}
                    // Typed back character for character: never machine-translated.
                    translate="no"
                    className="min-w-0 flex-1 py-1 font-mono text-sm break-all select-all in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base"
                  >
                    {phrase}
                  </code>
                  <CopyButton
                    value={phrase}
                    label="the text to type"
                    size="icon-xs"
                  />
                </div>
                <Input
                  ref={inputRef}
                  id={inputId}
                  aria-describedby={`${inputId}-name${mismatch ? ` ${inputId}-why` : ""}`}
                  aria-invalid={mismatch || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  translate="no"
                  className="font-mono text-foreground"
                  value={typed}
                  onChange={(event) => {
                    setTyped(event.target.value)
                    setRefused(false)
                  }}
                />
                {/* Polite: updates while typing; omitted at rest to avoid blank void above footer. */}
                {mismatch ? (
                  <FieldError id={`${inputId}-why`} role="status">
                    Doesn&apos;t match yet (case and outer spaces ignored)
                  </FieldError>
                ) : null}
              </Field>
            ) : null}
            <DialogError message={error} />
          </AlertDialogBody>
          {/* 40px buttons on touch screens, like the FormBar's (§7). */}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelRef} disabled={busy}>
              {cancel}
            </AlertDialogCancel>
            <Button
              ref={confirmRef}
              type="submit"
              variant={destructive ? "destructive" : "default"}
              // aria-disabled, not disabled: the button keeps focus while
              // it runs, and a click on a mismatch says why (`refused`).
              aria-disabled={busy || blocked || stuck || undefined}
              aria-busy={busy || undefined}
            >
              <span className="relative inline-flex items-center justify-center">
                <span
                  className={cn(
                    "transition-opacity duration-150 ease-out",
                    busy ? "opacity-0" : "opacity-100"
                  )}
                >
                  {activeShown.action}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-0 inline-flex items-center justify-center transition-opacity duration-150 ease-out",
                    busy ? "opacity-100" : "opacity-0"
                  )}
                >
                  <Spinner
                    aria-hidden="true"
                    role={undefined}
                    aria-label={undefined}
                    className={cn(!busy && "animate-none")}
                  />
                </span>
              </span>
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Type-to-confirm matching: spaces at the ends and capitals don't count. */
export function confirmPhraseMatches(typed: string, phrase: string): boolean {
  return typed.trim().toLowerCase() === phrase.trim().toLowerCase()
}
