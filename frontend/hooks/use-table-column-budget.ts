"use client"

import { useMemo, useRef, useState } from "react"

import {
  resolveTableColumnBudget,
  type ColumnBudgetItem,
  type TableColumnBudgetResult,
} from "@/components/kit/table-columns"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

type EnvMetrics = {
  containerWidth: number | null
  rootFontPx: number
  viewportWidth: number | null
}

/**
 * Measures the table's `@container/table` surface width (`clientWidth`),
 * document root font size (`rem` scale), and viewport width (for legacy
 * `hidden md:table-cell` classes), then resolves which columns fit above their
 * readability floors. Select Mode's checkbox column is not counted: entering
 * it never hides a column, it narrows the flexible ones (`widthsOf`).
 *
 * - Before client measurement (`clientWidth === 0` during SSR or while hidden
 *   via `max-sm:hidden`), returns `measured: false` with an empty `hiddenIds`
 *   set so CSS `@container/table` / media classes govern first paint cleanly.
 * - Once measured, returns the exact `hiddenIds` set (so primitives omit hidden
 *   columns from the DOM and `colSpan` always equals the exact visible count)
 *   and `minTableWidth` when remaining essential columns exceed the container.
 */
export function useTableColumnBudget(
  containerRef: React.RefObject<HTMLElement | null>,
  columns: readonly ColumnBudgetItem[],
  options?: {
    /** Extra fixed width in px reserved by non-data columns. */
    extraFixedPx?: number
    /** Disable dynamic budget calculation (e.g. when `fixedLayout={false}`). */
    enabled?: boolean
  }
): TableColumnBudgetResult {
  const extraFixedPx = options?.extraFixedPx ?? 0
  const enabled = options?.enabled ?? true
  const [metrics, setMetrics] = useState<EnvMetrics>({
    containerWidth: null,
    rootFontPx: 16,
    viewportWidth: null,
  })
  // What the solver was last asked, and what it answered: a resize that
  // changes neither (most frames of a sidebar animation) re-renders nothing.
  const inputs = useRef({ columns, extraFixedPx })
  const answered = useRef("")
  const measureRef = useRef<(force: boolean) => void>(() => {})

  useIsomorphicLayoutEffect(() => {
    if (!enabled) return
    const el = containerRef.current
    if (!el) return

    // Cache root font size outside ResizeObserver so sidebar collapse/expand
    // frames never trigger synchronous getComputedStyle recalculations.
    let cachedRootFontPx =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    let deferredDuringSidebar = false

    const refreshRootFont = () => {
      cachedRootFontPx =
        parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    }

    const measure = (force: boolean) => {
      // clientWidth excludes the surface's border, matching the exact inner
      // width available to `<table>`.
      const cw = el.clientWidth
      const rf = cachedRootFontPx
      const vw = typeof window !== "undefined" ? window.innerWidth : null
      const now = inputs.current
      const result = resolveTableColumnBudget(now.columns, cw, {
        extraFixedPx: now.extraFixedPx,
        rootFontPx: rf,
        viewportWidth: vw,
      })
      const answer = [
        result.measured,
        rf,
        [...result.hiddenIds].join(","),
        result.overflowFallback,
        result.minTableWidth,
      ].join("|")
      if (!force && answer === answered.current) return
      answered.current = answer
      setMetrics((prev) =>
        prev.containerWidth === cw &&
        prev.rootFontPx === rf &&
        prev.viewportWidth === vw
          ? prev
          : { containerWidth: cw, rootFontPx: rf, viewportWidth: vw }
      )
    }
    measureRef.current = measure

    measure(true)
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (el.closest('[data-sidebar-transitioning="true"]')) {
              deferredDuringSidebar = true
              return
            }
            measure(false)
          })
        : null
    resizeObserver?.observe(el)

    // Watch root font-size changes (e.g. accessibility text scaling or theme zoom).
    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            refreshRootFont()
            measure(false)
          })
        : null
    mutationObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class"],
    })

    const onResize = () => {
      refreshRootFont()
      measure(false)
    }
    const onSidebarSettled = () => {
      if (!deferredDuringSidebar) return
      deferredDuringSidebar = false
      measure(false)
    }
    window.addEventListener("resize", onResize, { passive: true })
    window.addEventListener("ashy:sidebar-settled", onSidebarSettled)
    return () => {
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener("resize", onResize)
      window.removeEventListener("ashy:sidebar-settled", onSidebarSettled)
    }
  }, [containerRef, enabled])

  // New columns or options: ask again at the width the table has now.
  useIsomorphicLayoutEffect(() => {
    inputs.current = { columns, extraFixedPx }
    measureRef.current(true)
  }, [columns, extraFixedPx])

  return useMemo(() => {
    if (!enabled) {
      return {
        measured: false,
        containerWidth: null,
        rootFontPx: metrics.rootFontPx,
        hiddenIds: new Set<string>(),
        overflowFallback: false,
        minTableWidth: null,
      }
    }
    return resolveTableColumnBudget(columns, metrics.containerWidth, {
      extraFixedPx,
      rootFontPx: metrics.rootFontPx,
      viewportWidth: metrics.viewportWidth,
    })
  }, [
    columns,
    enabled,
    extraFixedPx,
    metrics.containerWidth,
    metrics.rootFontPx,
    metrics.viewportWidth,
  ])
}
