"use client"

import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from "react"
import { usePathname } from "next/navigation"
import { SearchIcon, XIcon } from "lucide-react"

import type { PaletteBodyProps } from "@/components/kit/command-palette-body"
import type { NavGroup } from "@/components/kit/shell-nav"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import { onOpenPalette, type PaletteEntry } from "@/lib/commands"
import {
  dismissShellOverlays,
  hasOpenModalOverlay,
  isBareKey,
  isPaletteShortcut,
  isTypingTarget,
  onDismissShellOverlays,
  resolveOpenPopupReturnFocus,
} from "@/lib/shortcuts"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

type PaletteBody = ComponentType<PaletteBodyProps>
let loadedBody: PaletteBody | null = null
const loadBody = () =>
  import("./command-palette-body").then((m) => (loadedBody = m.default))

/**
 * The list (cmdk, ~20 kB gzipped with its own dialog code) loads on demand:
 * in an idle moment after the page, or at the first open, whichever comes
 * first. Held as a plain component, not `lazy`: that suspends once even when
 * its code is here, and React then holds the placeholder for 300 ms.
 */
function usePaletteBody(open: boolean) {
  const [Body, setBody] = useState<PaletteBody | null>(() => loadedBody)
  useEffect(() => {
    if (Body) return
    let gone = false
    const load = () =>
      loadBody().then(
        (body) => {
          if (!gone) setBody(() => body)
        },
        // Offline or a new deploy: the next open tries again.
        () => {}
      )
    if (open) {
      void load()
      return () => {
        gone = true
      }
    }
    // Off the first load, ready before the reader reaches for ⌘K.
    const idle =
      window.requestIdleCallback ??
      ((run: () => void) => window.setTimeout(run, 1500))
    const id = idle(() => void load())
    return () => {
      gone = true
      ;(window.cancelIdleCallback ?? window.clearTimeout)(id)
    }
  }, [Body, open])
  return Body
}

/**
 * ⌘K / Ctrl+K (docs/DESIGN_GUIDELINES.md §7 Shell and navigation): a search over the panel's
 * pages, the panel's entities (`usePaletteSearch`), the current page's own
 * commands (`useCommands`), the pages visited lately in this tab, an
 * optional static index (`index`: docs sections), and the theme. Mounted by
 * `AppShell commandPalette`, which also puts its button with the ⌘K hint in
 * the top bar.
 *
 * - ⌘K / Ctrl+K toggles it from anywhere, inputs included (a chord, like
 *   ⌘B for the sidebar).
 * - `/` opens it on a page with no list search (SearchInput owns `/` where
 *   there is one). Never while typing; inside the palette `/` and `d` are
 *   just letters typed into its search.
 * - Entity searches run as you type (debounced, aborted when superseded),
 *   grouped under the entity's name, with a "Search items for '...'" row
 *   when the source gives a `listHref`.
 * - Enter runs the highlighted row; the palette closes first, then the
 *   command runs, so a command that opens a dialog gets the focus.
 * - Esc closes it and focus goes back where it was.
 */
const indexUrlCache = new Map<string, Promise<readonly PaletteEntry[]>>()
function loadIndexUrl(url: string): Promise<readonly PaletteEntry[]> {
  let hit = indexUrlCache.get(url)
  if (!hit) {
    hit = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<PaletteEntry[]>
      })
      .catch((error) => {
        // Evict failed requests so the next ⌘K open retries cleanly.
        indexUrlCache.delete(url)
        throw error
      })
    indexUrlCache.set(url, hit)
  }
  return hit
}

export function CommandPalette({
  nav,
  index,
  indexUrl,
  commandGroups,
}: {
  nav: NavGroup[]
  /** Extra static rows (docs sections, reference pages), grouped by `group`. */
  index?: readonly PaletteEntry[]
  /** Optional JSON URL lazily fetched on first open instead of inlining into SSR HTML. */
  indexUrl?: string
  /**
   * Only page commands in these groups are listed; default all. A docs site
   * whose live examples register demo commands lists just its "Example" group.
   */
  commandGroups?: readonly string[]
}) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [resetKey, setResetKey] = useState(0)
  const [fetchedIndex, setFetchedIndex] = useState<
    readonly PaletteEntry[] | undefined
  >(undefined)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const openRef = useRef(open)
  const prevPathRef = useRef(pathname)
  const suppressFinalFocusRef = useRef(false)
  useIsomorphicLayoutEffect(() => {
    openRef.current = open
    if (open) suppressFinalFocusRef.current = false
  }, [open])
  useIsomorphicLayoutEffect(() => {
    if (prevPathRef.current === pathname) return
    prevPathRef.current = pathname
    if (pathname === null || !openRef.current) return
    suppressFinalFocusRef.current = true
    setOpen(false)
  }, [pathname])
  useEffect(
    () =>
      onDismissShellOverlays((reason) => {
        if (reason === "palette" || !openRef.current) return
        suppressFinalFocusRef.current = true
        setOpen(false)
      }),
    []
  )
  const Body = usePaletteBody(open)

  const captureReturnFocus = useCallback((fallback?: HTMLElement | null) => {
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !popupRef.current?.contains(active)
    ) {
      const { insidePopup, trigger: popupTrigger } =
        resolveOpenPopupReturnFocus(active)
      if (insidePopup) {
        returnFocusRef.current = popupTrigger ?? fallback ?? triggerRef.current
        return
      }
      returnFocusRef.current = active
    } else {
      returnFocusRef.current = fallback ?? null
    }
  }, [])

  const openPalette = useCallback(
    (fallback?: HTMLElement | null) => {
      captureReturnFocus(fallback)
      dismissShellOverlays("palette")
      setOpen(true)
    },
    [captureReturnFocus]
  )

  useEffect(() => {
    if (!open || !indexUrl || index !== undefined || fetchedIndex !== undefined)
      return
    let cancelled = false
    loadIndexUrl(indexUrl)
      .then((entries) => {
        if (!cancelled) setFetchedIndex(entries)
      })
      .catch(() => {
        // Leave fetchedIndex undefined so opening again retries.
      })
    return () => {
      cancelled = true
    }
  }, [open, indexUrl, index, fetchedIndex])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return
      if (isPaletteShortcut(event)) {
        if (hasOpenModalOverlay(popupRef.current)) return
        event.preventDefault()
        if (openRef.current) {
          setOpen(false)
        } else {
          openPalette()
        }
        return
      }
      // `/` is the page's search box where it has one (SearchInput); the
      // palette is the search everywhere else.
      if (!isBareKey(event, "/") || event.defaultPrevented) return
      if (hasOpenModalOverlay(popupRef.current)) return
      if (
        isTypingTarget(event.target) ||
        isTypingTarget(document.activeElement)
      )
        return
      const searchInputs = document.querySelectorAll<HTMLElement>(
        "[data-slot=search-input] input"
      )
      if (Array.from(searchInputs).some((el) => el.getClientRects().length > 0))
        return
      event.preventDefault()
      openPalette()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [openPalette])
  useEffect(
    () =>
      onOpenPalette(() => {
        openPalette()
      }),
    [openPalette]
  )

  return (
    <>
      {/* Ghost and 32px like every other top-bar control (the sidebar
          toggle, the theme toggle); icon-only on phones. */}
      <Button
        ref={triggerRef}
        variant="ghost"
        className="text-muted-foreground max-sm:w-8 max-sm:px-0!"
        // Starts with the visible word, so voice control finds it (label in name).
        aria-label="Search pages and actions"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => openPalette(triggerRef.current)}
      >
        <SearchIcon data-icon="inline-start" aria-hidden />
        <span className="max-sm:hidden">Search</span>
        <KbdGroup className="ml-1 max-sm:hidden" aria-hidden>
          <Kbd className="transition-colors duration-150 group-hover/button:bg-kbd-hover group-hover/button:text-foreground">
            {/* Both are sent; MOD_KEY_SCRIPT picks before the first paint. */}
            <span className="in-data-[mod-key=ctrl]:hidden">⌘</span>
            <span className="hidden in-data-[mod-key=ctrl]:inline">Ctrl</span>
          </Kbd>
          <Kbd className="transition-colors duration-150 group-hover/button:bg-kbd-hover group-hover/button:text-foreground">
            K
          </Kbd>
        </KbdGroup>
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(next) => {
          if (!next) setResetKey((n) => n + 1)
        }}
      >
        <DialogContent
          ref={popupRef}
          showCloseButton={false}
          finalFocus={() => {
            if (suppressFinalFocusRef.current) {
              suppressFinalFocusRef.current = false
              return false
            }
            const active = document.activeElement
            if (
              active &&
              active !== document.body &&
              !popupRef.current?.contains(active)
            ) {
              return false
            }
            const target = returnFocusRef.current
            if (target?.isConnected) return target
            return triggerRef.current?.isConnected ? triggerRef.current : true
          }}
          // The list ends inside a row, with a mouse and on touch.
          className="[--palette-list-h:min(24.75rem,60dvh)] pointer-coarse:[--palette-list-h:min(24rem,60dvh)] top-[min(12dvh,8rem)] max-h-[calc(100dvh-min(12dvh,8rem)-1.5rem)] origin-top translate-y-0 gap-0 overflow-clip p-0 sm:max-w-lg"
        >
          <DialogTitle className="sr-only">Command palette</DialogTitle>
          <DialogDescription className="sr-only">
            Search pages and actions. Arrow keys move, Enter runs, Escape
            closes.
          </DialogDescription>
          {Body ? (
            createElement(Body, {
              nav,
              index: index ?? fetchedIndex,
              commandGroups,
              open,
              resetKey,
              onClose: () => setOpen(false),
            })
          ) : (
            // Opened before the list arrived: hold its full height (the
            // search row h-11 = 2.75rem and CommandList's max), so it doesn't jump.
            <div
              className="h-[calc(var(--palette-list-h)+2.75rem)]"
              aria-busy
            />
          )}
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon"
                className="absolute top-1.5 right-1.5 z-20 hidden text-muted-foreground hover:text-foreground max-sm:inline-flex pointer-coarse:inline-flex"
              />
            }
          >
            <XIcon aria-hidden />
            <span className="sr-only">Close</span>
          </DialogClose>
        </DialogContent>
      </Dialog>
    </>
  )
}
