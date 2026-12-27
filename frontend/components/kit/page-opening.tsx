"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { usePathname } from "next/navigation"

import { toastsWaitForPage } from "@/components/ui/toast"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { usePendingPhase } from "@/hooks/use-pending-phase"
import { onPageOpening } from "@/lib/page-opening"
import { cn, detectBasePath, normalizePath, stripBasePath } from "@/lib/utils"

/** Shorter waits are not read out. */
const SAY_AFTER_MS = 1000
/** A press on the same link again is a retry only after this long. */
const RETRY_AFTER_MS = 10_000

/** "Open health-sampler" → "health-sampler". "Edit" and
 *  a notice ("Open: export-bundler failed") name no page. */
function nameOf(link: HTMLElement | null): string {
  const label = link?.getAttribute("aria-label") ?? link?.textContent ?? ""
  const name = label.replace(/^(open|back to)\s+/i, "").trim()
  const names = name !== label.trim() || !!link?.closest("nav")
  return names && name.length <= 80 ? name : "the page"
}

/**
 * The sign that a page is being opened, while its first answer is on the way:
 * a thin line at the lower edge of the top bar. AppShell mounts it once; a
 * screen does nothing for it.
 *
 * - Every way a page is opened counts (lib/page-opening.ts). A change of the
 *   filters, the sort or the page of a list stays on its page and does not.
 * - Nothing is drawn in the first 150ms. The line slows down and never
 *   arrives by itself; it fills and fades once the page or its skeleton is there.
 * - A press elsewhere takes over. A second press on the same link is ignored:
 *   Next would throw the first answer away and ask again.
 */
export function PageOpening() {
  const pathname = usePathname()
  // Pending from the start of the navigation until React shows the new page:
  // this transition is started inside the router's own, so both end together,
  // also when the page redirects or another one is opened instead.
  const [pending, startTransition] = useTransition()
  const { phase, show } = usePendingPhase(pending, {
    minVisibleMs: 0,
    fadeOutMs: 200,
  })
  const shown = phase === "visible"
  const [said, setSaid] = useState("")

  // Where the reader is, and the base path the panel is served under.
  const here = useRef({ path: "", base: "" })
  const opening = useRef<{
    url: string
    at: number
    /** What was pressed for it; null when it was opened from code. */
    link: HTMLAnchorElement | null
  } | null>(null)

  useIsomorphicLayoutEffect(() => {
    here.current = {
      path: normalizePath(pathname ?? "/"),
      base: detectBasePath(window.location.pathname, pathname),
    }
  }, [pathname])

  useEffect(() => {
    let pressed: HTMLAnchorElement | null = null
    /** Path and search as the router knows them, without the base path. */
    const appUrl = (href: string) => {
      const url = new URL(href, window.location.href)
      return (
        normalizePath(stripBasePath(url.pathname, here.current.base)) +
        url.search
      )
    }
    const onClick = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return
      const link = (event.target as Element | null)?.closest?.("a[href]")
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank")
        return
      pressed = link
      const now = opening.current
      if (
        now?.url === appUrl(link.href) &&
        Date.now() - now.at < RETRY_AFTER_MS
      )
        event.preventDefault()
    }
    const stop = onPageOpening((href) => {
      const url = appUrl(href)
      if (url.split("?")[0] === here.current.path) return
      const link = pressed && appUrl(pressed.href) === url ? pressed : null
      opening.current = { url, at: Date.now(), link }
      startTransition(() => {})
    })
    document.addEventListener("click", onClick, { capture: true })
    return () => {
      stop()
      document.removeEventListener("click", onClick, { capture: true })
    }
  }, [])

  useEffect(() => {
    if (!pending) return
    toastsWaitForPage(true)
    return () => {
      opening.current = null
      toastsWaitForPage(false)
    }
  }, [pending])

  useEffect(() => {
    if (!shown) return
    const timer = window.setTimeout(() => {
      setSaid(`Opening ${nameOf(opening.current?.link ?? null)}`)
    }, SAY_AFTER_MS)
    return () => {
      window.clearTimeout(timer)
      setSaid("")
    }
  }, [shown])

  return (
    <>
      <span role="status" className="sr-only">
        {said}
      </span>
      {/* On the bar's own bottom line, so it covers nothing of the page. */}
      {/* Not there before it is seen: an element that comes with the press has
          the browser style the whole page before it draws the press. */}
      {show ? (
        <span
          aria-hidden
          data-slot="page-opening"
          data-phase={phase}
          className={cn(
            "pointer-events-none absolute inset-x-0 -bottom-px h-0.5 origin-left bg-muted-foreground forced-colors:bg-[CanvasText]",
            phase === "visible"
              ? "scale-x-90 opacity-100 [transition:scale_20s_var(--ease-out),opacity_var(--transition-duration-150)_var(--ease-out)] motion-reduce:scale-x-100 starting:scale-x-0 starting:opacity-0"
              : "scale-x-100 opacity-0 [transition:scale_var(--transition-duration-100)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_var(--transition-duration-100)]"
          )}
        />
      ) : null}
    </>
  )
}
