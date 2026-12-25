"use client"

import { Fragment, useId, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { CircleAlertIcon } from "lucide-react"

import {
  setStripRoom,
  syncFootRoom,
  useFocusClearOf,
} from "@/components/kit/foot-room"
import { ErrorControls, RetryButton } from "@/components/kit/retry-button"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { createValueStore, useStoredValue } from "@/hooks/use-value-store"
import { cn } from "@/lib/utils"

type Failure = {
  title?: string
  what: string
  text: string
  reference?: string | null
  action?: React.ReactNode
  onRetry?: () => Promise<unknown> | void
  retrying: boolean
}

/** The parts of the page that failed to refresh. The first one draws the message for all. */
const failures = createValueStore<readonly (Failure & { id: string })[]>([])

const GAP = 12
const never = () => () => {}

/** Each reason once, as sentences: a server's own words often have no full stop. */
const inOneLine = (reasons: string[]) =>
  [...new Set(reasons)]
    .map((reason, i, all) =>
      i < all.length - 1 && !/[.!?]$/.test(reason) ? `${reason}.` : reason
    )
    .join(" ")

/**
 * `ErrorState stale`. On a page it floats over the foot of the page area, above
 * the bulk bar and the form bar, so nothing moves when it comes or goes. In a
 * dialog, a popup or a docs example, and without an AppShell, it stands where
 * it is written.
 */
export function ErrorStrip({
  className,
  ...own
}: Failure & { className?: string }) {
  const { title, what, text, reference, action, onRetry, retrying } = own
  const id = useId()
  const anchor = useRef<HTMLSpanElement>(null)
  const [place, setPlace] = useState<{
    home: HTMLElement | null
    foot: HTMLElement | null
  }>()
  const served = useSyncExternalStore(
    never,
    () => false,
    () => true
  )
  const all = useStoredValue(failures)
  const foot = place?.foot

  useIsomorphicLayoutEffect(() => {
    const at = anchor.current
    const onPage = at?.closest("#main") && !at.closest("[data-slot=example]")
    setPlace({
      home: at?.parentElement ?? null,
      foot: onPage ? document.getElementById("shell-foot") : null,
    })
  }, [])

  useIsomorphicLayoutEffect(() => {
    if (!foot) return
    const mine = { id, title, what, text, reference, action, onRetry, retrying }
    const now = failures.read()
    failures.write(
      now.some((one) => one.id === id)
        ? now.map((one) => (one.id === id ? mine : one))
        : [...now, mine]
    )
  }, [foot, id, title, what, text, reference, action, onRetry, retrying])
  useIsomorphicLayoutEffect(
    () => () => failures.write(failures.read().filter((one) => one.id !== id)),
    [id]
  )

  const strip = (
    <Strip
      failed={foot ? all : [own]}
      home={place?.home}
      // The float has the edge.
      className={cn(
        foot && "rounded-[calc(var(--radius-xl)-1px)] border-0",
        className
      )}
    />
  )
  return (
    <>
      <span ref={anchor} hidden />
      {foot
        ? all[0]?.id === id && createPortal(<Float>{strip}</Float>, foot)
        : // Drawn once, in its place; what the server sent stays as it is.
          (place || served) && strip}
    </>
  )
}

function Float({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const makeRoom = () => setStripRoom(el.offsetHeight + GAP)
    // Over the bulk bar before it is measured: it would glide there, and what
    // has the focus would clear the place it glides from.
    syncFootRoom()
    makeRoom()
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(makeRoom)
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      setStripRoom(0)
    }
  }, [])
  useFocusClearOf(ref, true)
  return (
    <div
      ref={ref}
      data-slot="error-float"
      className="absolute inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-30 mx-auto w-max max-w-[min(48rem,calc(100%-2*var(--page-px)))] rounded-xl border border-danger-button-edge bg-popover bg-clip-border shadow-popup transition-[opacity,translate] duration-150 ease-out motion-reduce:transition-none max-sm:w-[calc(100%-2*var(--page-px))] starting:opacity-0"
    >
      {children}
    </div>
  )
}

function Strip({
  failed,
  home,
  className,
}: {
  failed: readonly Failure[]
  home?: HTMLElement | null
  className?: string
}) {
  const names = [
    ...new Set(failed.filter((one) => !one.title).map((one) => one.what)),
  ]
  const heading = [
    ...failed.flatMap((one) => one.title ?? []),
    ...(names.length
      ? [`Could not refresh ${new Intl.ListFormat("en").format(names)}`]
      : []),
  ].join(", ")
  const references = failed.flatMap((one) => one.reference ?? [])
  const actions = failed.flatMap((one) => one.action ?? [])
  const retries = failed.flatMap((one) =>
    one.action ? [] : (one.onRetry ?? [])
  )
  return (
    <div
      role="alert"
      data-slot="error-strip"
      className={cn(
        "flex min-h-12 items-center gap-2 rounded-xl border border-danger-edge bg-danger-bg px-4 py-3",
        className
      )}
    >
      {/* The icon at the text's first line, the buttons at its middle. */}
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <CircleAlertIcon
          className="mt-0.5 size-4 shrink-0 text-danger-fg"
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-sm leading-5 text-pretty break-words">
          <span className="font-medium text-danger-fg">{heading}:</span>{" "}
          <span className="text-foreground">
            {inOneLine(failed.map((one) => one.text))}
          </span>
          {references.length ? (
            <span
              className="ml-1 font-mono text-xs text-muted-foreground select-all"
              translate="no"
            >
              {references.join(" ")}
            </span>
          ) : null}
        </p>
      </div>
      {actions.length || retries.length ? (
        <ErrorControls
          home={home}
          className="-my-1 flex shrink-0 items-center gap-2"
        >
          {actions.map((action, index) => (
            <Fragment key={index}>{action}</Fragment>
          ))}
          {retries.length ? (
            <RetryButton
              retrying={failed.some((one) => one.retrying)}
              onRetry={() => Promise.all(retries.map((retry) => retry()))}
            />
          ) : null}
        </ErrorControls>
      ) : null}
    </div>
  )
}
