"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"

import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { preserveUserHistoryState } from "@/hooks/use-search-state"
import { plural } from "@/lib/format"
import { dismissShellOverlays } from "@/lib/shortcuts"

/**
 * Asks before an editor with unsaved edits is left (docs/DESIGN_GUIDELINES.md §7 Inputs and forms).
 *
 * - Closing the tab or reloading: the browser's own "Leave site?" prompt.
 * - A plain click on any in-app link to another page (Back to ..., the
 *   sidebar, a chip, a row) opens a ConfirmDialog first; confirming goes
 *   there. Links to the same page (`?tab=...`, `#...`), new-tab clicks
 *   (⌘/Ctrl/Shift/middle) and external links go through untouched; the
 *   popstate a `#...` jump fires is not read as Back.
 * - The browser's Back / Forward: while dirty the page keeps one spare
 *   history entry of its own URL, so Back lands on it (nothing changes on
 *   screen, URL and content stay in step) and the same dialog asks;
 *   confirming goes back for real.
 * - `leave(to)` asks the same question from code (a Cancel button).
 * - `done(to)` after a save / create / delete: goes there without asking
 *   and never leaves this page behind in the history (Back from the record
 *   never returns to a stale form, and never lands on a second copy of the
 *   record). A no-op once the page has been left.
 * - Saving: keep the guard on while the save runs (`useLeaveGuard(dirty)`,
 *   not `dirty && !busy`), so leaving mid-save asks; pass the dialog a
 *   `description` saying a save is running.
 *
 *   const guard = useLeaveGuard(dirty)
 *   <Button onClick={() => guard.leave("/projects")}>Cancel</Button>
 *   <LeaveGuardDialog guard={guard} changes={["Name", "Concurrency"]} />
 *
 * A form in a dialog or a sheet asks the same through `useCloseGuard`.
 */
const BACK = "__back__"
const MARK = "__kitLeaveGuard"

/**
 * Dirty editors right now, outermost first. Kit code that navigates from a
 * script (the command palette, chart points, timeline marks) goes through
 * `useGuardedPush`, which asks the innermost guard first: router.push alone
 * skipped the guard.
 */
const activeGuards: ((to: string) => boolean)[] = []

function registerActiveGuard(ask: (to: string) => boolean) {
  activeGuards.push(ask)
  return () => {
    const index = activeGuards.lastIndexOf(ask)
    if (index !== -1) activeGuards.splice(index, 1)
  }
}

/** `push(to)` that asks a dirty editor first, like a link click would. */
export function useGuardedPush() {
  const router = useRouter()
  return (to: string) => {
    for (let i = activeGuards.length - 1; i >= 0; i--) {
      if (activeGuards[i](to)) return
    }
    router.push(to)
  }
}

function guarded() {
  const state: unknown = window.history.state
  return !!state && typeof state === "object" && MARK in state
}

function pushSpare() {
  const state: unknown = window.history.state
  window.history.pushState(
    { ...(state && typeof state === "object" ? state : {}), [MARK]: true },
    "",
    window.location.href
  )
}

/**
 * Runs `then` when our own history step lands (the next popstate), or
 * `otherwise` if it hasn't within a second. A listener left waiting would
 * fire on some later, unrelated Back and navigate from a page long gone.
 */
function afterPop(then: () => void, otherwise: () => void) {
  const onPop = () => {
    window.clearTimeout(timer)
    then()
  }
  const timer = window.setTimeout(() => {
    window.removeEventListener("popstate", onPop)
    otherwise()
  }, 1000)
  window.addEventListener("popstate", onPop, { once: true })
}

/** The Navigation API, where the browser has it (not in TS's DOM lib yet). */
type NavigationLike = {
  currentEntry: { index: number } | null
  entries: () => { url: string | null }[]
}

/** The URL `steps` entries back in this tab's history, when the browser says. */
function entryBefore(steps: number): URL | null {
  const nav = (window as Window & { navigation?: NavigationLike }).navigation
  const index = nav?.currentEntry?.index
  if (!nav || index === undefined || index - steps < 0) return null
  const url = nav.entries()[index - steps]?.url
  return url ? new URL(url) : null
}

export function useLeaveGuard(when: boolean) {
  const router = useRouter()
  const [leaveTo, setLeaveTo] = useState<string | null>(null)
  const bypass = useRef(false)
  const mounted = useRef(true)
  /** The guard is listening (dirty, effect running). */
  const armed = useRef(false)
  /** The next popstate is the cleanup's own `history.back()`: not a Back press. */
  const skipPop = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!when) return
    bypass.current = false
    armed.current = true
    if (!guarded()) pushSpare()
    let lastHref = window.location.href
    const onPop = () => {
      if (skipPop.current) {
        // Our own step off the old spare entry landed after a re-edit:
        // the spare is back in place (see the cleanup), nothing to ask.
        skipPop.current = false
        lastHref = window.location.href
        return
      }
      if (bypass.current) return
      const here = window.location
      const last = new URL(lastHref)
      const hashOnly =
        here.href !== lastHref &&
        here.pathname === last.pathname &&
        here.search === last.search
      lastHref = here.href
      // An in-page jump (`#carve`, a hash link or Back between two of
      // them) stays on this page: nothing is left, nothing to ask.
      if (hashOnly) return
      // Back left the spare entry: put it back and ask.
      pushSpare()
      lastHref = window.location.href
      dismissShellOverlays("guard")
      setLeaveTo(BACK)
    }
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const link = (event.target as Element | null)?.closest?.("a[href]")
      // Not a page change: a new tab, or a download (a `download` link, or
      // a blob:/data: URL, as a file made in the page is saved).
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target === "_blank" ||
        link.hasAttribute("download")
      )
        return
      const url = new URL(link.href, window.location.href)
      if (
        url.protocol === "blob:" ||
        url.protocol === "data:" ||
        url.origin !== window.location.origin ||
        url.pathname === window.location.pathname
      )
        return
      event.preventDefault()
      event.stopPropagation()
      dismissShellOverlays("guard")
      setLeaveTo(url.pathname + url.search + url.hash)
    }
    const ask = (to: string) => {
      const url = new URL(to, window.location.href)
      if (
        url.origin !== window.location.origin ||
        url.pathname === window.location.pathname
      )
        return false
      dismissShellOverlays("guard")
      setLeaveTo(url.pathname + url.search + url.hash)
      return true
    }
    const unregisterGuard = registerActiveGuard(ask)
    window.addEventListener("beforeunload", onUnload)
    window.addEventListener("popstate", onPop)
    document.addEventListener("click", onClick, { capture: true })
    return () => {
      armed.current = false
      unregisterGuard()
      window.removeEventListener("beforeunload", onUnload)
      window.removeEventListener("popstate", onPop)
      document.removeEventListener("click", onClick, { capture: true })
      // Saved or discarded while still on the page: drop the spare entry,
      // so one Back press leaves again. (After an unmount, the page has
      // already gone somewhere else: leave the history alone.)
      queueMicrotask(() => {
        if (mounted.current && !bypass.current && guarded()) {
          bypass.current = true
          // Saved, then edited again before this Back has landed: the new
          // guard is listening when its popstate arrives. Registered before
          // the new guard's listener, so it runs first: it puts the spare
          // entry back and tells that listener to ignore this one pop.
          window.addEventListener(
            "popstate",
            () => {
              if (!armed.current) return
              skipPop.current = true
              if (!guarded()) pushSpare()
            },
            { once: true }
          )
          window.history.back()
        }
      })
    }
  }, [when])

  return {
    leaveTo,
    /** The question is up. */
    asking: leaveTo !== null,
    /**
     * Saved / deleted: go to `to` without asking. When the entry before this
     * page already is `to` (edit opened from the record), it goes back to it
     * and refreshes, so the history holds no second copy; otherwise it
     * replaces this page. Once this page has been left (a slow save the
     * reader didn't wait for), it does nothing: never pull them back.
     */
    done: (to: string) => {
      if (!mounted.current) return
      bypass.current = true
      setLeaveTo(null)
      const spare = guarded() ? 1 : 0
      const before = entryBefore(spare + 1)
      const target = new URL(to, window.location.href)
      if (
        before &&
        before.pathname === target.pathname &&
        before.search === target.search
      ) {
        afterPop(
          () => router.refresh(),
          () => router.replace(to)
        )
        window.history.go(-(spare + 1))
      } else if (spare) {
        // Step off the spare entry first, then replace this page itself.
        afterPop(
          () => router.replace(to),
          () => router.replace(to)
        )
        window.history.back()
      } else router.replace(to)
    },
    /** Go to `to`, asking first while there are unsaved edits. */
    leave: (to: string) => {
      if (when) setLeaveTo(to)
      else router.push(to)
    },
    cancel: () => setLeaveTo(null),
    confirm: () => {
      const to = leaveTo
      setLeaveTo(null)
      if (!to || !mounted.current) return
      bypass.current = true
      if (to === BACK) {
        // The spare entry, then the real step back.
        window.history.go(guarded() ? -2 : -1)
      } else if (guarded()) {
        // Replace the spare entry, so Back from there returns here once.
        router.replace(to)
      } else {
        router.push(to)
      }
    },
  }
}

/**
 * The same question for a form in a Dialog or a Sheet: Escape, a click
 * outside, the X and Cancel close it at once while nothing is changed, and
 * ask first when something is. Close after a save with your own
 * `onOpenChange(false)`, which never asks.
 *
 *   const guard = useCloseGuard({ open, onOpenChange: setOpen, dirty })
 *   <Dialog open={open} onOpenChange={guard.onOpenChange}>
 *     <DialogContent>
 *       <form>... <Button onClick={guard.close}>Cancel</Button></form>
 *       <LeaveGuardDialog guard={guard} changes={changes} />
 *
 * Render the LeaveGuardDialog inside the content, outside the form: nested,
 * its own Escape and outside clicks never reach the dialog under it.
 */
export function useCloseGuard({
  open,
  onOpenChange,
  dirty,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  dirty: boolean
}) {
  const router = useRouter()
  const [pending, setPending] = useState<"close" | string | null>(null)
  const bypass = useRef(false)
  const mounted = useRef(true)
  const isArmed = useRef(false)
  const skipPop = useRef(false)
  const ownsSpare = useRef(false)
  // Closed while the question was up (a save that landed): it goes too, and
  // the next opening starts without it.
  if (pending !== null && !open) setPending(null)
  const armed = open && dirty

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!armed) return
    bypass.current = false
    isArmed.current = true
    if (!guarded()) {
      pushSpare()
      ownsSpare.current = true
    }
    let lastHref = window.location.href
    const onPop = () => {
      if (skipPop.current) {
        skipPop.current = false
        lastHref = window.location.href
        return
      }
      if (bypass.current) return
      const here = window.location
      const last = new URL(lastHref)
      const hashOnly =
        here.href !== lastHref &&
        here.pathname === last.pathname &&
        here.search === last.search
      lastHref = here.href
      if (hashOnly) return
      // Back left the spare entry: put it back and ask.
      pushSpare()
      ownsSpare.current = true
      lastHref = window.location.href
      dismissShellOverlays("guard")
      setPending(BACK)
    }
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const link = (event.target as Element | null)?.closest?.("a[href]")
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target === "_blank" ||
        link.hasAttribute("download")
      )
        return
      const url = new URL(link.href, window.location.href)
      if (
        url.protocol === "blob:" ||
        url.protocol === "data:" ||
        url.origin !== window.location.origin ||
        (url.pathname === window.location.pathname &&
          url.search === window.location.search)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      dismissShellOverlays("guard")
      setPending(url.pathname + url.search + url.hash)
    }
    const ask = (to: string) => {
      const url = new URL(to, window.location.href)
      if (
        url.origin !== window.location.origin ||
        (url.pathname === window.location.pathname &&
          url.search === window.location.search &&
          url.hash === window.location.hash)
      )
        return false
      dismissShellOverlays("guard")
      setPending(url.pathname + url.search + url.hash)
      return true
    }
    const unregisterGuard = registerActiveGuard(ask)
    window.addEventListener("beforeunload", onUnload)
    window.addEventListener("popstate", onPop)
    document.addEventListener("click", onClick, { capture: true })
    return () => {
      isArmed.current = false
      unregisterGuard()
      window.removeEventListener("beforeunload", onUnload)
      window.removeEventListener("popstate", onPop)
      document.removeEventListener("click", onClick, { capture: true })
      // Saved, discarded or closed while still on the page: drop the spare
      // entry we pushed, restoring any URL update made while closing (such as
      // clearing `?inspect=...`) so popping the spare never reopens the dialog.
      queueMicrotask(() => {
        if (
          mounted.current &&
          !bypass.current &&
          ownsSpare.current &&
          guarded()
        ) {
          bypass.current = true
          ownsSpare.current = false
          const desiredHref = window.location.href
          window.addEventListener(
            "popstate",
            () => {
              if (isArmed.current) {
                skipPop.current = true
                if (!guarded()) {
                  pushSpare()
                  ownsSpare.current = true
                }
                return
              }
              if (window.location.href !== desiredHref) {
                window.history.replaceState(
                  preserveUserHistoryState(window.history.state),
                  "",
                  desiredHref
                )
              }
            },
            { once: true }
          )
          window.history.back()
        }
      })
    }
  }, [armed])

  const change = (next: boolean) => {
    if (!next && dirty) setPending("close")
    else onOpenChange(next)
  }
  return {
    asking: pending !== null,
    /** For the Dialog's / Sheet's own `onOpenChange`. */
    onOpenChange: change,
    /** For the Cancel button. */
    close: () => change(false),
    cancel: () => setPending(null),
    confirm: () => {
      const target = pending
      setPending(null)
      if (!target || !mounted.current) return
      if (target === BACK) {
        bypass.current = true
        const steps = guarded() ? -2 : -1
        ownsSpare.current = false
        onOpenChange(false)
        window.history.go(steps)
      } else if (target === "close") {
        onOpenChange(false)
      } else {
        bypass.current = true
        const replace = guarded()
        ownsSpare.current = false
        onOpenChange(false)
        if (replace) router.replace(target)
        else router.push(target)
      }
    },
  }
}

/** More changed fields than this read as "and 3 more". */
const NAMED_CHANGES = 4

function changesLost(changes: readonly string[]) {
  const rest = changes.length - NAMED_CHANGES
  // One left over is named: "and 1 more" is no shorter.
  const named = rest > 1 ? changes.slice(0, NAMED_CHANGES) : changes
  return `${plural(changes.length, "change is", "changes are")} lost: ${named.join(", ")}${rest > 1 ? ` and ${rest} more` : ""}.`
}

/**
 * The question itself, for `useLeaveGuard` (a page) and `useCloseGuard` (a
 * dialog or sheet): "Leave without saving?", Keep editing / Discard changes.
 * `changes`: the labels of the changed fields, so it says what is lost.
 */
export function LeaveGuardDialog({
  guard,
  changes,
  title = "Leave without saving?",
  description,
  action = "Discard changes",
}: {
  guard: { asking: boolean; cancel: () => void; confirm: () => void }
  /** Labels of the changed fields: "2 changes are lost: Name, Concurrency." */
  changes?: readonly string[]
  title?: string
  /** Instead of the sentence about the changes (a save that is running). */
  description?: React.ReactNode
  action?: string
}) {
  return (
    <ConfirmDialog
      open={guard.asking}
      onOpenChange={(open) => {
        if (!open) guard.cancel()
      }}
      title={title}
      description={
        description ??
        (changes?.length
          ? changesLost(changes)
          : "The changes you made here are lost.")
      }
      action={action}
      // "Cancel" answered a Cancel press with its opposite.
      cancel="Keep editing"
      returnFocus={() => {
        const surface = document.querySelector<HTMLElement>(
          [
            '[data-slot="dialog-content"][data-open]:not([data-ending-style]):not([data-closed])',
            '[data-slot="sheet-content"][data-open]:not([data-ending-style]):not([data-closed])',
            '[data-slot="drawer-popup"][data-open]:not([data-ending-style]):not([data-closed])',
          ].join(",")
        )
        if (surface) {
          return (
            surface.querySelector<HTMLElement>(
              "input:not([type=hidden]):not(:disabled),textarea:not(:disabled),button:not(:disabled)"
            ) ?? surface
          )
        }
        const status = document.querySelector<HTMLElement>(
          "[data-slot=form-bar-status]"
        )
        if (status && status.getClientRects().length > 0) return status
        const main = document.getElementById("main")
        return main?.querySelector<HTMLElement>("h1") ?? main
      }}
      onConfirm={guard.confirm}
    />
  )
}
