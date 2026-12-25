"use client"

import { useEffect, useMemo, useRef, type RefObject } from "react"

/** Where a menu opens, in viewport px: the pointer, or the left edge of what
 * opened it (with its `height`). */
export type MenuPoint = { x: number; y: number; height?: number }

/**
 * The anchor of a menu opened at a point (a right-click). Such a menu is pinned
 * to the screen, not to what is under it: scrolling the page away from under it
 * or resizing the viewport/main column closes it.
 */
export function useMenuPoint({
  point,
  open,
  popup,
  onClose,
}: {
  point: MenuPoint | null
  /** Open at `point` now; false also for a menu under its button. */
  open: boolean
  popup: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const latestOnClose = useRef(onClose)
  useEffect(() => {
    latestOnClose.current = onClose
  })
  useEffect(() => {
    if (!open) return
    const onScroll = (event: Event) => {
      if (popup.current?.contains(event.target as Node)) return
      latestOnClose.current()
    }
    const onResize = () => {
      latestOnClose.current()
    }
    window.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    })
    window.addEventListener("resize", onResize, { passive: true })
    let observer: ResizeObserver | null = null
    const main = document.getElementById("main")
    if (main && typeof ResizeObserver !== "undefined") {
      let lastWidth: number | null = null
      observer = new ResizeObserver((entries) => {
        const nextWidth = entries[0]?.contentRect.width
        if (nextWidth === undefined) return
        if (lastWidth === null) {
          lastWidth = nextWidth
          return
        }
        if (Math.abs(nextWidth - lastWidth) > 0.5) {
          lastWidth = nextWidth
          latestOnClose.current()
        }
      })
      observer.observe(main)
    }
    return () => {
      window.removeEventListener("scroll", onScroll, true)
      window.removeEventListener("resize", onResize)
      observer?.disconnect()
    }
  }, [open, popup])

  return useMemo(
    () => ({
      getBoundingClientRect: () =>
        new DOMRect(point?.x ?? 0, point?.y ?? 0, 0, point?.height ?? 0),
    }),
    [point]
  )
}
