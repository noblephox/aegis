"use client"

import { useMemo, useRef, useState } from "react"

import {
  resolveTableColumnBudget,
  type ColumnBudgetItem,
  type TableColumnBudgetResult,
} from "@/components/kit/table-columns"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import {
  refreshRootFont,
  rootFontPx,
  watchRootFont,
} from "@/hooks/use-root-font"

type EnvMetrics = {
  containerWidth: number | null
  rootFontPx: number
  viewportWidth: number | null
}

/**
 * Measures the table's `@container/table` surface width (`clientWidth`),
 * document root font size (`rem` scale), and viewport width (for legacy
 * `hidden md:table-cell` classes), then resolves which columns fit above their
 * floors. Where rows can be ticked, room for Select Mode's checkbox column is
 * always kept: entering it hides no column and cuts no name.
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
    /** Rows can be ticked: keep the checkbox column's room. */
    selectColumn?: boolean
    /** Disable dynamic budget calculation (e.g. when `fixedLayout={false}`). */
    enabled?: boolean
  }
): TableColumnBudgetResult {
  const extraFixedPx = options?.extraFixedPx ?? 0
  const selectColumn = options?.selectColumn ?? false
  const enabled = options?.enabled ?? true
  const [metrics, setMetrics] = useState<EnvMetrics>({
    containerWidth: null,
    rootFontPx: 16,
    viewportWidth: null,
  })
  // What the solver was last asked, and what it answered: a resize that
  // changes neither (most frames of a sidebar animation) re-renders nothing.
  const inputs = useRef({ columns, extraFixedPx, selectColumn })
  const answered = useRef("")
  const measureRef = useRef<(force: boolean) => void>(() => {})

  useIsomorphicLayoutEffect(() => {
    if (!enabled) return
    const el = containerRef.current
    if (!el) return

    refreshRootFont()
    let deferredDuringSidebar = false

    const measure = (force: boolean) => {
      // clientWidth excludes the surface's border, matching the exact inner
      // width available to `<table>`.
      const cw = el.clientWidth
      const rf = rootFontPx()
      const vw = typeof window !== "undefined" ? window.innerWidth : null
      const now = inputs.current
      const result = resolveTableColumnBudget(now.columns, cw, {
        extraFixedPx: now.extraFixedPx,
        selectColumn: now.selectColumn,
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

    const unwatchRootFont = watchRootFont(() => measure(false))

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
      unwatchRootFont()
      window.removeEventListener("resize", onResize)
      window.removeEventListener("ashy:sidebar-settled", onSidebarSettled)
    }
  }, [containerRef, enabled])

  // New columns or options: ask again at the width the table has now.
  useIsomorphicLayoutEffect(() => {
    inputs.current = { columns, extraFixedPx, selectColumn }
    measureRef.current(true)
  }, [columns, extraFixedPx, selectColumn])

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
      selectColumn,
      rootFontPx: metrics.rootFontPx,
      viewportWidth: metrics.viewportWidth,
    })
  }, [
    columns,
    enabled,
    extraFixedPx,
    selectColumn,
    metrics.containerWidth,
    metrics.rootFontPx,
    metrics.viewportWidth,
  ])
}
