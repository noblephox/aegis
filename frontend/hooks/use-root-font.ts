"use client"

import { useSyncExternalStore } from "react"

/**
 * The size of `1rem` in px: 16, or what the reader set in the browser. The
 * kit's letters follow it, so what is worked out in px from a text's width
 * (`textWidth`, table columns, the axes and centres of charts) is worked out
 * with it.
 */
let rootFont = 0
const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

/** Reads it again, and tells who listens when it is another. */
export function refreshRootFont() {
  const next =
    parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  if (next === rootFont) return
  rootFont = next
  for (const listener of [...listeners]) listener()
}

/** The size as last read: no style is worked out again for it. */
export function rootFontPx(): number {
  if (!rootFont) refreshRootFont()
  return rootFont
}

/** Calls `listener` when it changes (text scaling, a theme's zoom). */
export function watchRootFont(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("resize", refreshRootFont, { passive: true })
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(refreshRootFont)
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["style", "class"],
      })
    }
  }
  listeners.add(listener)
  refreshRootFont()
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    window.removeEventListener("resize", refreshRootFont)
    observer?.disconnect()
    observer = null
  }
}

/** `rootFontPx` for a component; 16 on the server. */
export function useRootFont(): number {
  return useSyncExternalStore(watchRootFont, rootFontPx, () => 16)
}
