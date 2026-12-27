"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { DURATION } from "@/lib/motion"
import { onPageOpening } from "@/lib/page-opening"
import { cn } from "@/lib/utils"

const MIN_SKELETON_DWELL_MS = 500
const ROUTE_CROSSFADE_MS = DURATION.fold
const FAST_ENTER_MS = DURATION.quick

type RouteLoadingContextValue = {
  /**
   * Registers an active `PageSkeleton` element so `PageFrame` can coordinate
   * fast-enter (< delayMs) vs. ghost-hold + cross-fade (>= delayMs) when Next.js
   * Suspense unmounts `loading.tsx` synchronously on RSC resolution.
   */
  registerSkeleton: (el: HTMLElement, delayMs: number) => () => void
}

const RouteLoadingContext = createContext<RouteLoadingContextValue | null>(null)

export function useRouteLoading(): RouteLoadingContextValue | null {
  return useContext(RouteLoadingContext)
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function sanitizeGhostTree(root: HTMLElement) {
  const strip = (node: Element) => {
    node.removeAttribute("id")
    node.removeAttribute("role")
    node.removeAttribute("aria-busy")
    node.removeAttribute("aria-label")
    if (node.getAttribute("data-slot") === "page-skeleton") {
      node.setAttribute("data-slot", "page-skeleton-ghost")
    }
  }
  strip(root)
  root
    .querySelectorAll(
      "[id], [role], [aria-busy], [aria-label], [data-slot='page-skeleton']"
    )
    .forEach(strip)
}

const noSubscription = () => () => {}

/**
 * When the skeleton starts to show, on `performance.now()`'s clock. Its fade
 * and its pulse both count from here, so whatever takes its place goes on where
 * it was. The running animation knows best: the server's skeleton was there
 * long before any script.
 */
function revealTime(el: HTMLElement, fallback: number): number {
  const reveal = el
    .getAnimations?.()
    .find(
      (animation) =>
        (animation as CSSAnimation).animationName === "skeleton-reveal"
    )
  const delay = reveal?.effect?.getComputedTiming().delay
  return typeof reveal?.startTime === "number" && typeof delay === "number"
    ? reveal.startTime + delay
    : fallback
}

/** Puts a skeleton's fade and pulse where they are when it shows from `revealAt`. */
function continueFrom(el: HTMLElement, revealAt: number) {
  el.style.setProperty(
    "--skeleton-delay",
    `${Math.round(revealAt - performance.now())}ms`
  )
}

/**
 * Persistent route-loading coordinator inside `#main`:
 *
 * One wait shows one set of placeholders, which appears once:
 *
 * - A page there at once (served whole, or cached): zero animation.
 * - Until a skeleton shows, the page that was left stays in sight: its own
 *   elements, put into `[data-slot="page-ghost"]` before the next frame. It
 *   fades as the skeleton appears. Never a blank page in between.
 * - Fast dynamic loads (< 150ms where `PageSkeleton` never painted): the page
 *   takes the place of the one left in one frame. Where none was left,
 *   `.animate-page-enter` (100ms opacity fade) once on `[data-slot="page-body"]`.
 * - Slow dynamic loads (>= 150ms where `PageSkeleton` revealed): mounts a
 *   sanitized static ghost clone in `[data-slot="page-ghost"]`, holds until
 *   500ms dwell elapses (150ms fade-in + 350ms steady visibility), then
 *   cross-fades cleanly over 200ms. The server's skeleton too, once this runs.
 * - A skeleton that takes another's place (nested `loading.tsx`, a `Suspense`
 *   in the page) goes on where that one was: no second delay, fade or pulse.
 *
 * `contained` (the panel column, PAGE_CONTAINER) marks the page as a stack of
 * blocks: on phones every block gap in it (`gap-6`) is 16px, the page's side
 * margin (app/kit.css, `[data-slot="page"]`). Screens just write `gap-6`.
 */
export function PageFrame({
  contained = false,
  className,
  children,
}: {
  contained?: boolean
  className?: string
  children: React.ReactNode
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const ghostRef = useRef<HTMLDivElement>(null)
  const timersRef = useRef<{
    holdTimer: number | null
    exitTimer: number | null
    enterTimer: number | null
    raf: number | null
  }>({
    holdTimer: null,
    exitTimer: null,
    enterTimer: null,
    raf: null,
  })
  /** The skeleton that left in this very commit: the next one takes over from it. */
  const handOverRef = useRef<{ mountedAt: number; revealAt: number } | null>(
    null
  )
  /** When the mounted skeleton shows, while it does not yet. */
  const waitsUntilRef = useRef<number | null>(null)
  /** Where the page stood as it was left: the shell scrolls the next one up. */
  const leftAtRef = useRef(0)
  /** Its charts as they were drawn: Recharts empties its own as it goes. */
  const chartsRef = useRef(new Map<Element, Node>())

  const clearTransitions = useCallback(() => {
    const t = timersRef.current
    if (t.holdTimer !== null) {
      window.clearTimeout(t.holdTimer)
      t.holdTimer = null
    }
    if (t.exitTimer !== null) {
      window.clearTimeout(t.exitTimer)
      t.exitTimer = null
    }
    if (t.enterTimer !== null) {
      window.clearTimeout(t.enterTimer)
      t.enterTimer = null
    }
    if (t.raf !== null) {
      window.cancelAnimationFrame(t.raf)
      t.raf = null
    }
    if (ghostRef.current) {
      ghostRef.current.replaceChildren()
      ghostRef.current.style.translate = ""
      ghostRef.current.style.removeProperty("--skeleton-delay")
    }
    if (frameRef.current) {
      delete frameRef.current.dataset.routePhase
    }
    bodyRef.current?.classList.remove("animate-page-enter")
  }, [])

  useEffect(() => clearTransitions, [clearTransitions])

  const isLeaving = () => frameRef.current?.dataset.routePhase === "leaving"

  // React has taken the old page out and put an unseen skeleton in. This runs
  // before the frame is drawn, so the old page never goes.
  useIsomorphicLayoutEffect(() => {
    const frame = frameRef.current
    const body = bodyRef.current
    const ghost = ghostRef.current
    if (!frame || !body || !ghost) return
    const main = frame.closest<HTMLElement>("#main")
    const stay = () => {
      if (isLeaving())
        ghost.style.translate = `0 ${(main?.scrollTop ?? 0) - leftAtRef.current}px`
    }
    const stop = onPageOpening(() => {
      if (isLeaving()) return
      leftAtRef.current = main?.scrollTop ?? 0
      chartsRef.current = new Map(
        Array.from(body.querySelectorAll(".recharts-surface"), (chart) => [
          chart,
          chart.cloneNode(true),
        ])
      )
    })
    const observer = new MutationObserver((records) => {
      const left = waitsUntilRef.current
      if (left === null || performance.now() >= left || isLeaving()) return
      const page = records
        .flatMap((record) => Array.from(record.removedNodes))
        .filter(
          (node) =>
            node instanceof HTMLElement &&
            !node.isConnected &&
            !node.matches("[data-slot=page-skeleton], script, style, template")
        )
      const charts = chartsRef.current
      chartsRef.current = new Map()
      if (!page.length) return
      charts.forEach((copy, chart) =>
        chart.parentNode?.replaceChild(copy, chart)
      )
      ghost.replaceChildren(...page)
      continueFrom(ghost, left)
      frame.dataset.routePhase = "leaving"
      stay()
      timersRef.current.holdTimer = window.setTimeout(
        clearTransitions,
        left - performance.now() + DURATION.base + 32
      )
    })
    observer.observe(body, { childList: true })
    main?.addEventListener("scroll", stay, { passive: true })
    return () => {
      stop()
      observer.disconnect()
      main?.removeEventListener("scroll", stay)
    }
  }, [clearTransitions])

  /** A shown skeleton gave way to its page: hold its copy, then cross-fade. */
  const holdGhost = useCallback(
    (el: HTMLElement, revealAt: number) => {
      const frame = frameRef.current
      const ghost = ghostRef.current
      if (!frame || !ghost || !frame.isConnected) return
      clearTransitions()
      const fadeOutMs = prefersReducedMotion() ? 0 : ROUTE_CROSSFADE_MS
      const remaining = Math.max(
        0,
        MIN_SKELETON_DWELL_MS - (performance.now() - revealAt)
      )
      if (remaining === 0 && fadeOutMs === 0) return

      const clone = el.cloneNode(true) as HTMLElement
      sanitizeGhostTree(clone)
      continueFrom(clone, revealAt)
      ghost.replaceChildren(clone)
      frame.dataset.routePhase = "holding"

      const beginExit = () => {
        timersRef.current.holdTimer = null
        if (fadeOutMs <= 0) {
          ghost.replaceChildren()
          delete frame.dataset.routePhase
          return
        }
        frame.dataset.routePhase = "exiting"
        // +32ms paint cushion ensures opacity reaches 0.00 before DOM teardown.
        timersRef.current.exitTimer = window.setTimeout(() => {
          timersRef.current.exitTimer = null
          ghost.replaceChildren()
          delete frame.dataset.routePhase
        }, fadeOutMs + 32)
      }

      if (remaining > 0) {
        timersRef.current.holdTimer = window.setTimeout(beginExit, remaining)
      } else {
        // Ensure at least one painted frame in "holding" so page-body starts at 0
        // before transitioning to 1 during "exiting".
        timersRef.current.raf = window.requestAnimationFrame(() => {
          timersRef.current.raf = null
          beginExit()
        })
      }
    },
    [clearTransitions]
  )

  const registerSkeleton = useCallback(
    (el: HTMLElement, delayMs: number) => {
      const before = handOverRef.current
      // The page that was left stays for the next skeleton of the same wait.
      if (!before || !isLeaving()) clearTransitions()
      const now = performance.now()
      handOverRef.current = null
      const mountedAt = before?.mountedAt ?? now
      let revealAt = now + delayMs
      if (before) {
        revealAt =
          before.revealAt <= now
            ? before.revealAt
            : Math.max(now, Math.min(before.revealAt, mountedAt + delayMs))
        continueFrom(el, revealAt)
      }
      waitsUntilRef.current = revealAt

      return () => {
        waitsUntilRef.current = null
        const body = bodyRef.current
        if (!body || !frameRef.current?.isConnected) return
        revealAt = revealTime(el, revealAt)
        const handOver = { mountedAt, revealAt }
        handOverRef.current = handOver
        const leaving = isLeaving()
        const revealed = performance.now() >= revealAt
        queueMicrotask(() => {
          if (handOverRef.current !== handOver) return
          handOverRef.current = null
          if (leaving && !revealed) clearTransitions()
        })

        if (revealed) {
          holdGhost(el, revealAt)
          return
        }
        if (leaving || prefersReducedMotion()) return
        if (body.classList.contains("animate-page-enter")) {
          body.classList.remove("animate-page-enter")
          // Only force a synchronous reflow when restarting an already-active enter animation.
          void body.offsetWidth
        }
        body.classList.add("animate-page-enter")
        timersRef.current.enterTimer = window.setTimeout(() => {
          timersRef.current.enterTimer = null
          body.classList.remove("animate-page-enter")
        }, FAST_ENTER_MS + 40)
      }
    },
    [clearTransitions, holdGhost]
  )

  // A page opened by its address: React never mounts the server's skeleton, it
  // swaps it for the streamed page by itself. The same hold, seen from outside.
  useIsomorphicLayoutEffect(() => {
    const body = bodyRef.current
    const el = body?.querySelector<HTMLElement>(
      ":scope > [data-slot=page-skeleton][data-served]"
    )
    if (!body || !el) return
    const revealAt = revealTime(el, performance.now())
    const observer = new MutationObserver(() => {
      if (el.parentElement === body) return
      observer.disconnect()
      if (
        performance.now() >= revealAt &&
        !body.querySelector(":scope > [data-slot=page-skeleton]")
      )
        holdGhost(el, revealAt)
    })
    observer.observe(body, { childList: true })
    return () => observer.disconnect()
  }, [holdGhost])

  const contextValue = useMemo<RouteLoadingContextValue>(
    () => ({ registerSkeleton }),
    [registerSkeleton]
  )

  return (
    <RouteLoadingContext value={contextValue}>
      <div
        ref={frameRef}
        data-slot={contained ? "page" : undefined}
        className={cn("grid min-w-0", className)}
      >
        <div
          ref={bodyRef}
          data-slot="page-body"
          className={cn(
            "col-start-1 row-start-1 grid min-w-0 content-start *:min-w-0",
            contained ? "gap-6" : "gap-[inherit]"
          )}
        >
          {children}
        </div>
        <div
          ref={ghostRef}
          data-slot="page-ghost"
          aria-hidden="true"
          inert
          className={cn(
            "pointer-events-none col-start-1 row-start-1 grid min-w-0 content-start *:min-w-0 empty:hidden",
            contained ? "gap-6" : "gap-[inherit]"
          )}
        />
      </div>
    </RouteLoadingContext>
  )
}

/**
 * Client shell for `PageSkeleton` so Server Component `loading.tsx` routes
 * register automatically with `PageFrame`'s coordinator on mount/unmount.
 */
export function PageSkeletonFrame({
  variant,
  delay,
  children,
}: {
  variant: "list" | "detail" | "form" | "title"
  delay: number
  children: React.ReactNode
}) {
  const routeLoading = useRouteLoading()
  const ref = useRef<HTMLDivElement>(null)
  // Sent with the page itself, not put up by a navigation (app/kit.css waits longer).
  const fromServer = useSyncExternalStore(
    noSubscription,
    () => false,
    () => true
  )
  const [served] = useState(fromServer && delay > 0)

  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el || el.closest("[data-slot=example]")) return
    const isRouteSkeleton =
      el.parentElement?.getAttribute("data-slot") === "page-body"
    const foot =
      isRouteSkeleton && variant === "form" && delay > 0 && delay !== 150
        ? document.getElementById("shell-foot")
        : null
    if (foot) {
      foot.style.setProperty("--skeleton-delay", `${delay}ms`)
    }
    const unregister =
      routeLoading && delay > 0
        ? routeLoading.registerSkeleton(el, delay)
        : undefined
    return () => {
      unregister?.()
      if (foot) foot.style.removeProperty("--skeleton-delay")
    }
  }, [routeLoading, variant, delay])

  return (
    <div
      ref={ref}
      data-slot="page-skeleton"
      data-variant={variant}
      data-served={served || undefined}
      className={cn("grid gap-6 *:min-w-0", delay > 0 && "animate-skeleton-in")}
      style={
        delay > 0 && delay !== 150
          ? ({ "--skeleton-delay": `${delay}ms` } as React.CSSProperties)
          : undefined
      }
      role="status"
      aria-busy="true"
      aria-label="Loading..."
    >
      {children}
    </div>
  )
}
