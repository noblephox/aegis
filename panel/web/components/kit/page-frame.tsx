"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { cn } from "@/lib/utils"

const MIN_SKELETON_DWELL_MS = 250
const SKELETON_REVEAL_MS = 150
const ROUTE_CROSSFADE_MS = 150
const FAST_ENTER_MS = 120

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
  root.classList.remove("animate-skeleton-in")
  root.style.removeProperty("--skeleton-delay")
}

/**
 * Persistent route-loading coordinator inside `#main`:
 *
 * - Initial SSR & instant cached navigations: zero animation (`frameAnim === "none"`).
 * - Fast dynamic loads (< 150ms where `PageSkeleton` never painted): applies
 *   `.animate-page-enter` (120ms opacity fade) once on `[data-slot="page-body"]`.
 * - Slow dynamic loads (>= 150ms where `PageSkeleton` revealed): mounts a
 *   sanitized static ghost clone in `[data-slot="page-ghost"]`, holds until
 *   400ms total dwell elapses, then cross-fades cleanly over 150ms.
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
    raf1: number | null
    raf2: number | null
  }>({
    holdTimer: null,
    exitTimer: null,
    enterTimer: null,
    raf1: null,
    raf2: null,
  })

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
    if (t.raf1 !== null) {
      window.cancelAnimationFrame(t.raf1)
      t.raf1 = null
    }
    if (t.raf2 !== null) {
      window.cancelAnimationFrame(t.raf2)
      t.raf2 = null
    }
    ghostRef.current?.replaceChildren()
    if (frameRef.current) {
      delete frameRef.current.dataset.routePhase
    }
    bodyRef.current?.classList.remove("animate-page-enter")
  }, [])

  useEffect(() => clearTransitions, [clearTransitions])

  const registerSkeleton = useCallback(
    (el: HTMLElement, delayMs: number) => {
      clearTransitions()
      const mountedAt = performance.now()
      let revealedAt: number | null = null
      let disposed = false

      const revealTimer = window.setTimeout(() => {
        if (!disposed) revealedAt = performance.now()
      }, delayMs)

      return () => {
        disposed = true
        window.clearTimeout(revealTimer)

        const frame = frameRef.current
        const body = bodyRef.current
        const ghost = ghostRef.current
        if (!frame || !body || !ghost || !frame.isConnected) return

        const now = performance.now()
        const elapsed = now - mountedAt
        const wasRevealed = revealedAt !== null || elapsed >= delayMs
        const reduced = prefersReducedMotion()

        if (!wasRevealed) {
          if (reduced) return
          body.classList.remove("animate-page-enter")
          // Restart the fast-enter animation cleanly on the newly committed route.
          void body.offsetWidth
          body.classList.add("animate-page-enter")
          timersRef.current.enterTimer = window.setTimeout(() => {
            timersRef.current.enterTimer = null
            body.classList.remove("animate-page-enter")
          }, FAST_ENTER_MS + 40)
          return
        }

        // Slow load: ghost-hold & cross-fade applies cleanly across both contained
        // panel pages and full-bleed docs layouts.
        const effectiveRevealedAt = revealedAt ?? mountedAt + delayMs
        const shownFor = Math.max(0, now - effectiveRevealedAt)
        const remaining = Math.max(0, MIN_SKELETON_DWELL_MS - shownFor)
        const fadeOutMs = reduced ? 0 : ROUTE_CROSSFADE_MS

        if (remaining === 0 && fadeOutMs === 0) return

        const clone = el.cloneNode(true) as HTMLElement
        sanitizeGhostTree(clone)

        const startOpacity = reduced
          ? 1
          : Math.min(1, Math.max(0.05, shownFor / SKELETON_REVEAL_MS))
        clone.style.opacity = String(startOpacity)

        ghost.replaceChildren(clone)
        frame.dataset.routePhase = "holding"

        if (startOpacity < 1) {
          const remainFadeIn = Math.max(16, Math.round(SKELETON_REVEAL_MS - shownFor))
          timersRef.current.raf1 = window.requestAnimationFrame(() => {
            timersRef.current.raf1 = null
            clone.style.transition = `opacity ${remainFadeIn}ms cubic-bezier(0.22, 1, 0.36, 1)`
            clone.style.opacity = "1"
          })
        }

        const beginExit = () => {
          timersRef.current.holdTimer = null
          if (fadeOutMs <= 0) {
            ghost.replaceChildren()
            delete frame.dataset.routePhase
            return
          }
          frame.dataset.routePhase = "exiting"
          timersRef.current.exitTimer = window.setTimeout(() => {
            timersRef.current.exitTimer = null
            ghost.replaceChildren()
            delete frame.dataset.routePhase
          }, fadeOutMs)
        }

        if (remaining > 0) {
          timersRef.current.holdTimer = window.setTimeout(beginExit, remaining)
        } else {
          // Ensure at least one painted frame in "holding" so page-body starts at 0
          // before transitioning to 1 during "exiting".
          timersRef.current.raf2 = window.requestAnimationFrame(() => {
            timersRef.current.raf2 = null
            beginExit()
          })
        }
      }
    },
    [clearTransitions]
  )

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
          className={cn(
            "pointer-events-none col-start-1 row-start-1 grid min-w-0 content-start empty:hidden *:min-w-0",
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

  useIsomorphicLayoutEffect(() => {
    if (!routeLoading || delay <= 0 || !ref.current) return
    return routeLoading.registerSkeleton(ref.current, delay)
  }, [routeLoading, delay])

  return (
    <div
      ref={ref}
      data-slot="page-skeleton"
      data-variant={variant}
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
