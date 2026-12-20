"use client"

import * as React from "react"

import { usePendingPhase } from "@/hooks/use-pending-phase"
import { cn } from "@/lib/utils"

/**
 * Pure-React anti-blink wrapper for client-owned loading states (popovers,
 * dynamic chunks, cards, and inline panels):
 *
 * - `< delayMs` (default 150ms): never paints `fallback`, mounting `children` cleanly.
 * - `>= delayMs`: reveals `fallback`, holds it for at least `minVisibleMs` (450ms),
 *   then smoothly cross-fades (`fadeOutMs`, 200ms) into `children` with zero blank dip.
 */
export function LoadingGate({
  loading,
  fallback,
  children,
  delayMs = 150,
  minVisibleMs = 450,
  fadeOutMs = 200,
  className,
}: {
  loading: boolean
  fallback: React.ReactNode
  children: React.ReactNode
  delayMs?: number
  minVisibleMs?: number
  fadeOutMs?: number
  className?: string
}) {
  const { phase, show, exiting } = usePendingPhase(loading, {
    delayMs,
    minVisibleMs,
    fadeOutMs,
  })

  const showChildren = !loading && (exiting || !show)

  // Always keep `children` at the same DOM depth/element across `exiting -> idle`
  // so React never unmounts focused controls (e.g. inside Base UI Popovers).
  return (
    <div
      data-slot="loading-gate"
      data-phase={phase}
      className={cn(
        show && "grid",
        "min-w-0",
        (loading || show) && className
      )}
    >
      {showChildren ? (
        <div
          style={{ transitionDuration: `${fadeOutMs}ms` }}
          className={cn(
            show && "col-start-1 row-start-1",
            "min-w-0 transition-opacity ease-[cubic-bezier(0.22,1,0.36,1)]",
            exiting
              ? "animate-in fade-in-0 opacity-100 motion-reduce:animate-none"
              : "opacity-100"
          )}
        >
          {children}
        </div>
      ) : null}
      {show ? (
        <div
          aria-hidden={exiting || undefined}
          style={{ transitionDuration: `${fadeOutMs}ms` }}
          className={cn(
            "col-start-1 row-start-1 min-w-0 transition-opacity ease-[cubic-bezier(0.22,1,0.36,1)]",
            exiting
              ? "pointer-events-none opacity-0"
              : "animate-in fade-in-0 opacity-100 motion-reduce:animate-none"
          )}
        >
          {fallback}
        </div>
      ) : null}
    </div>
  )
}
