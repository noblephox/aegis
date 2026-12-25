"use client"

import { useRef } from "react"

import { useSidebar } from "@/components/ui/sidebar"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

/**
 * Default viewport width below which the expanded sidebar auto-folds to its
 * 48px icon rail (`768px..1279px`), giving narrow desktops (+208px) enough
 * horizontal budget so TabsList, FilterBar, MainAside, and tables never cramp.
 */
export const SIDEBAR_AUTO_COLLAPSE_BELOW = 1280

const writeCookie = (open: boolean) => {
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : ""
  document.cookie = `sidebar_state=${open}; path=/; max-age=${60 * 60 * 24 * 7}; SameSite=Lax${secure}`
}

/**
 * Folds the sidebar to its icon rail on tablet and narrow-desktop widths
 * (`768px` up to `below - 1`, default `1279px`) and gives it back when the
 * window grows to `below` (`xl`, `1280px`) again. Below `768px` the sidebar
 * renders as an off-canvas `Sheet` popover. The user's saved preference (the
 * `sidebar_state` cookie) is preserved so desktop reloads stay unchanged.
 * Renders nothing; must sit inside AppShell (SidebarProvider).
 */
export function SidebarAutoCollapse({
  below = SIDEBAR_AUTO_COLLAPSE_BELOW,
}: {
  /** Fold to icon rail below this viewport width in px (min 769; default 1280). */
  below?: number
} = {}) {
  const { open, setOpen } = useSidebar()
  const openRef = useRef(open)
  const prevOpenRef = useRef(open)
  const setOpenRef = useRef(setOpen)
  const autoCollapsed = useRef(false)
  const pendingAutoFold = useRef(false)

  useIsomorphicLayoutEffect(() => {
    setOpenRef.current = setOpen
  }, [setOpen])

  useIsomorphicLayoutEffect(() => {
    const changed = prevOpenRef.current !== open
    prevOpenRef.current = open
    openRef.current = open
    if (!changed) return
    if (pendingAutoFold.current && !open) {
      pendingAutoFold.current = false
      return
    }
    // Any open/close transition not triggered by our own auto-fold reflects an
    // explicit user toggle; stop overriding their choice when resizing back up.
    pendingAutoFold.current = false
    autoCollapsed.current = false
  }, [open])

  // Layout effect: fold before the first client paint after hydration.
  useIsomorphicLayoutEffect(() => {
    const maxPx = Math.max(768, Math.round(below) - 1)
    const mql = window.matchMedia(`(max-width: ${maxPx}px)`)
    const root = document.documentElement
    const apply = (instant: boolean) => {
      if (mql.matches) {
        if (!autoCollapsed.current && openRef.current) {
          autoCollapsed.current = true
          pendingAutoFold.current = true
          if (instant) {
            // The server rendered it expanded (the cookie): fold it without
            // the 200ms width transition, so a reload shows no collapse flash.
            root.dataset.sidebarInstant = ""
            requestAnimationFrame(() => {
              delete root.dataset.sidebarAutoFold
              requestAnimationFrame(() => delete root.dataset.sidebarInstant)
            })
          } else {
            delete root.dataset.sidebarAutoFold
          }
          setOpenRef.current(false)
          writeCookie(true)
          return
        }
      } else if (autoCollapsed.current) {
        autoCollapsed.current = false
        if (!openRef.current) setOpenRef.current(true)
      }
      // Our own fold is still on its way (StrictMode runs this twice): its frame removes the mark.
      if (pendingAutoFold.current) return
      delete root.dataset.sidebarAutoFold
    }
    apply(true)
    const onChange = () => apply(false)
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [below])

  return null
}
