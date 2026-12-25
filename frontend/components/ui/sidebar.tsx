"use client"

import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useIsMobile } from "@/hooks/use-mobile"
import {
  createValueStore,
  useStoredValue,
  useValueStore,
  type ValueStore,
} from "@/hooks/use-value-store"
import { openOnPress } from "@/lib/open-on-press"
import {
  dismissShellOverlays,
  hasOpenModalOverlay,
  onDismissShellOverlays,
  resolveOpenPopupReturnFocus,
} from "@/lib/shortcuts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { SidebarSurfaceProvider } from "@/components/ui/sidebar-surface"
import { PanelLeftIcon } from "lucide-react"

const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
// Local edit: exact 48px inner icon rail (8 + 32 + 8); variant="sidebar" adds +1px for border-r.
const SIDEBAR_WIDTH_ICON = "3rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"

type SidebarContextProps = {
  state: "expanded" | "collapsed"
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
  suppressMobileFinalFocusRef: React.RefObject<boolean>
  mobileReturnFocusRef: React.RefObject<HTMLElement | null>
}

// Local edit: a store, not the value. The sidebar folds before the page under
// it is hydrated (hooks/use-value-store.ts).
const NO_SIDEBAR = createValueStore<SidebarContextProps | null>(null)
const SidebarContext =
  React.createContext<ValueStore<SidebarContextProps | null>>(NO_SIDEBAR)
const SidebarCollapsibleContext = React.createContext<
  "offcanvas" | "icon" | "none"
>("icon")

function useOptionalSidebar() {
  return useStoredValue(React.useContext(SidebarContext))
}

function useSidebar() {
  const context = useOptionalSidebar()
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.")
  }

  return context
}

const noopSubscribe = () => () => {}
const isMacPlatform = () =>
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

function SidebarProvider({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobileState] = React.useState(false)
  const openMobileRef = React.useRef(openMobile)
  const suppressMobileFinalFocusRef = React.useRef(false)
  const mobileReturnFocusRef = React.useRef<HTMLElement | null>(null)
  if (!isMobile && openMobile) {
    setOpenMobileState(false)
  }
  useIsomorphicLayoutEffect(() => {
    openMobileRef.current = openMobile
    if (openMobile) suppressMobileFinalFocusRef.current = false
  }, [openMobile])

  const setOpenMobile = React.useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const next =
        typeof value === "function" ? value(openMobileRef.current) : value
      if (next && !openMobileRef.current) {
        const { insidePopup, trigger } = resolveOpenPopupReturnFocus()
        mobileReturnFocusRef.current = insidePopup ? trigger : null
        dismissShellOverlays("sidebar")
      }
      openMobileRef.current = next
      setOpenMobileState(next)
    },
    []
  )

  React.useEffect(
    () =>
      onDismissShellOverlays((reason) => {
        if (reason === "sidebar" || !openMobileRef.current) return
        suppressMobileFinalFocusRef.current = true
        mobileReturnFocusRef.current = null
        openMobileRef.current = false
        setOpenMobileState(false)
      }),
    []
  )

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  const [_open, _setOpen] = React.useState(defaultOpen)
  const open = openProp ?? _open
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === "function" ? value(open) : value
      if (setOpenProp) {
        setOpenProp(openState)
      } else {
        _setOpen(openState)
      }

      // This sets the cookie to keep the sidebar state.
      const secure =
        typeof window !== "undefined" && window.location.protocol === "https:"
          ? "; Secure"
          : ""
      document.cookie = `${SIDEBAR_COOKIE_NAME}=${openState}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}; SameSite=Lax${secure}`
    },
    [setOpenProp, open]
  )

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open)
  }, [isMobile, setOpen, setOpenMobile])

  // Adds a keyboard shortcut to toggle the sidebar.
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey
      )
        return
      if (
        event.key.toLowerCase() === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        const mobileSheet =
          isMobile && openMobileRef.current
            ? document.querySelector<HTMLElement>(
                '[data-sidebar="sidebar"][data-mobile="true"][data-open]'
              )
            : null
        if (hasOpenModalOverlay(mobileSheet)) return
        event.preventDefault()
        toggleSidebar()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isMobile, toggleSidebar])

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = open ? "expanded" : "collapsed"
  const wrapperRef = React.useRef<HTMLDivElement>(null)
  const prevOpenRef = React.useRef(open)

  // Local edit: mark the wrapper during the 200ms desktop rail slide so heavy
  // table column-budget ResizeObservers defer column mount/unmount until settle.
  React.useEffect(() => {
    const changed = prevOpenRef.current !== open
    prevOpenRef.current = open
    if (!changed || isMobile) return
    const wrapper = wrapperRef.current
    if (!wrapper) return
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return

    wrapper.dataset.sidebarTransitioning = "true"
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      delete wrapper.dataset.sidebarTransitioning
      window.dispatchEvent(new Event("ashy:sidebar-settled"))
    }
    const gap = wrapper.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')
    const onEnd = (event: TransitionEvent) => {
      if (event.target === gap && event.propertyName === "width") {
        finish()
      }
    }
    gap?.addEventListener("transitionend", onEnd)
    const timer = window.setTimeout(finish, 230)
    return () => {
      gap?.removeEventListener("transitionend", onEnd)
      window.clearTimeout(timer)
      if (!settled) {
        delete wrapper.dataset.sidebarTransitioning
      }
    }
  }, [open, isMobile])

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      suppressMobileFinalFocusRef,
      mobileReturnFocusRef,
    }),
    [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar]
  )

  const store = useValueStore<SidebarContextProps | null>(contextValue)

  return (
    <SidebarContext.Provider value={store}>
      <div
        ref={wrapperRef}
        data-slot="sidebar-wrapper"
        style={
          {
            "--sidebar-width": SIDEBAR_WIDTH,
            "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
            ...style,
          } as React.CSSProperties
        }
        className={cn(
          "group/sidebar-wrapper flex min-h-dvh w-full has-data-[variant=inset]:bg-sidebar",
          className
        )}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  className,
  children,
  dir,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right"
  variant?: "sidebar" | "floating" | "inset"
  collapsible?: "offcanvas" | "icon" | "none"
}) {
  const {
    isMobile,
    state,
    openMobile,
    setOpenMobile,
    suppressMobileFinalFocusRef,
    mobileReturnFocusRef,
  } = useSidebar()
  const mobileInnerRef = React.useRef<HTMLDivElement>(null)

  if (collapsible === "none") {
    return (
      <SidebarCollapsibleContext.Provider value={collapsible}>
        <div
          data-slot="sidebar"
          data-sidebar="sidebar"
          className={cn(
            "flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground",
            className
          )}
          {...props}
        >
          <div data-slot="sidebar-inner" className="flex size-full flex-col">
            <SidebarSurfaceProvider>{children}</SidebarSurfaceProvider>
          </div>
        </div>
      </SidebarCollapsibleContext.Provider>
    )
  }

  if (isMobile) {
    return (
      <SidebarCollapsibleContext.Provider value={collapsible}>
        <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
          <SheetContent
            dir={dir}
            data-sidebar="sidebar"
            data-sidebar-surface=""
            data-mobile="true"
            showCloseButton={false}
            // The current item, not the first: focus would scroll a long list
            // back to its top.
            initialFocus={() =>
              mobileInnerRef.current?.querySelector<HTMLElement>(
                '[aria-current="page"]'
              ) ?? true
            }
            finalFocus={() => {
              if (suppressMobileFinalFocusRef.current) {
                suppressMobileFinalFocusRef.current = false
                mobileReturnFocusRef.current = null
                return false
              }
              const target = mobileReturnFocusRef.current
              mobileReturnFocusRef.current = null
              if (target?.isConnected) return target
              return true
            }}
            className="w-(--sidebar-width) max-w-[calc(100vw-3rem)] border-sidebar-float-edge bg-sidebar bg-clip-padding p-0 text-sidebar-foreground"
            style={
              {
                "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
              } as React.CSSProperties
            }
            side={side}
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Sidebar</SheetTitle>
              <SheetDescription>Displays the mobile sidebar.</SheetDescription>
            </SheetHeader>
            <div
              ref={mobileInnerRef}
              data-slot="sidebar-inner"
              className="flex h-full w-full flex-col"
            >
              <SidebarSurfaceProvider>{children}</SidebarSurfaceProvider>
            </div>
          </SheetContent>
        </Sheet>
      </SidebarCollapsibleContext.Provider>
    )
  }

  const offcanvasCollapsed =
    state === "collapsed" && collapsible === "offcanvas"

  return (
    <SidebarCollapsibleContext.Provider value={collapsible}>
      <div
        className="group peer hidden text-sidebar-foreground md:block"
        data-state={state}
        data-collapsible={state === "collapsed" ? collapsible : ""}
        data-variant={variant}
        data-side={side}
        data-slot="sidebar"
      >
        {/* This is what handles the sidebar gap on desktop */}
        <div
          data-slot="sidebar-gap"
          className={cn(
            "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-out",
            "group-data-[collapsible=offcanvas]:w-0",
            "group-data-[side=right]:rotate-180",
            variant === "floating"
              ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+--spacing(4)+2px)]"
              : variant === "inset"
                ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+--spacing(4))]"
                : "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+1px)]"
          )}
        />
        <div
          data-slot="sidebar-container"
          data-side={side}
          inert={offcanvasCollapsed}
          aria-hidden={offcanvasCollapsed || undefined}
          className={cn(
            "fixed inset-y-0 z-10 hidden h-dvh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-out data-[side=left]:left-0 data-[side=left]:group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)] data-[side=right]:right-0 data-[side=right]:group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)] md:flex",
            // Adjust the padding for floating and inset variants.
            variant === "floating"
              ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+--spacing(4)+2px)]"
              : variant === "inset"
                ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+--spacing(4))]"
                : "border-shell-line group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+1px)] group-data-[side=left]:border-r group-data-[side=right]:border-l",
            className
          )}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            data-slot="sidebar-inner"
            className="flex size-full flex-col bg-sidebar group-data-[variant=floating]:overflow-clip group-data-[variant=floating]:rounded-xl group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-float-edge group-data-[variant=floating]:bg-clip-padding group-data-[variant=floating]:shadow-popup group-data-[variant=floating]:outline-hidden"
          >
            <SidebarSurfaceProvider>{children}</SidebarSurfaceProvider>
          </div>
        </div>
      </div>
    </SidebarCollapsibleContext.Provider>
  )
}

function SidebarTrigger({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { toggleSidebar, openMobile, isMobile } = useSidebar()
  const mac = React.useSyncExternalStore(
    noopSubscribe,
    isMacPlatform,
    () => true
  )

  return (
    <Tooltip disabled={isMobile && openMobile}>
      <TooltipTrigger
        render={
          <Button
            data-sidebar="trigger"
            data-slot="sidebar-trigger"
            variant="ghost"
            // Local edit: size="icon" (rounded-lg, 32px) matches sibling top-bar buttons.
            size="icon"
            aria-expanded={isMobile ? openMobile : undefined}
            aria-keyshortcuts="Meta+B Control+B"
            className={cn(className)}
            onClick={(event) => {
              onClick?.(event)
              toggleSidebar()
            }}
            {...props}
          />
        }
      >
        <PanelLeftIcon aria-hidden />
        <span className="sr-only">Toggle Sidebar</span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        Toggle sidebar <Kbd>{mac ? "⌘B" : "Ctrl+B"}</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}

function SidebarRail({ className, ...props }: React.ComponentProps<"button">) {
  const { toggleSidebar } = useSidebar()

  return (
    <button
      data-sidebar="rail"
      data-slot="sidebar-rail"
      aria-label="Toggle Sidebar"
      tabIndex={-1}
      onClick={toggleSidebar}
      title="Toggle Sidebar"
      className={cn(
        "absolute inset-y-0 z-20 hidden w-4 cursor-pointer transition-[left,right,translate,background-color] duration-200 ease-out group-data-[side=left]:-right-4 group-data-[side=right]:left-0 after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] hover:after:bg-sidebar-border in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize md:flex ltr:-translate-x-1/2 rtl:translate-x-1/2 [[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize",
        // eslint-disable-next-line no-restricted-syntax -- the off-canvas rail keeps the sidebar's own fill on hover: structure, not a state fill
        "group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar",
        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",
        "[[data-side=right][data-collapsible=offcanvas]_&]:-left-2",
        className
      )}
      {...props}
    />
  )
}

function SidebarInset({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-inset"
      className={cn(
        "relative flex w-full flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-surface md:peer-data-[variant=inset]:peer-data-[collapsible=offcanvas]:ml-2",
        className
      )}
      {...props}
    />
  )
}

function SidebarInput({
  className,
  ...props
}: React.ComponentProps<typeof Input>) {
  return (
    <Input
      data-slot="sidebar-input"
      data-sidebar="input"
      className={cn("h-8 w-full bg-control shadow-none", className)}
      {...props}
    />
  )
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn(
        "flex flex-col gap-2 border-b border-transparent px-4 py-3.5 transition-[padding,border-color] duration-200 ease-out group-data-[collapsible=icon]:px-2",
        className
      )}
      {...props}
    />
  )
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn(
        "flex flex-col gap-2 border-t border-transparent px-4 py-3.5 transition-[padding,border-color] duration-200 ease-out group-data-[collapsible=icon]:px-2 has-[[data-slot=sidebar-menu]:not([class*=-mx-2])]:px-2 [[data-mobile=true]_&]:pb-[calc(0.875rem+env(safe-area-inset-bottom))]",
        className
      )}
      {...props}
    />
  )
}

function SidebarSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="sidebar-separator"
      data-sidebar="separator"
      className={cn("mx-2 w-auto bg-sidebar-border", className)}
      {...props}
    />
  )
}

function SidebarContent({
  className,
  onScroll,
  ref,
  ...props
}: React.ComponentProps<"div">) {
  const localRef = React.useRef<HTMLDivElement | null>(null)

  const syncScrollEdges = React.useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const canUp = el.scrollTop > 2
    const canDown = el.scrollHeight - el.scrollTop - el.clientHeight > 2
    if (canUp !== (el.dataset.canScrollUp === "true")) {
      if (canUp) el.dataset.canScrollUp = "true"
      else delete el.dataset.canScrollUp
    }
    if (canDown !== (el.dataset.canScrollDown === "true")) {
      if (canDown) el.dataset.canScrollDown = "true"
      else delete el.dataset.canScrollDown
    }
  }, [])

  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )

  useIsomorphicLayoutEffect(() => {
    const el = localRef.current
    if (!el) return
    let raf = 0
    const update = () => {
      raf = 0
      syncScrollEdges(el)
    }
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update)
    }
    update()

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null
    ro?.observe(el)
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(schedule)
        : null
    mo?.observe(el, { childList: true, subtree: true })
    el.addEventListener("transitionend", schedule)
    window.addEventListener("resize", schedule, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      ro?.disconnect()
      mo?.disconnect()
      el.removeEventListener("transitionend", schedule)
      window.removeEventListener("resize", schedule)
    }
  }, [syncScrollEdges])

  return (
    <div
      ref={setRefs}
      data-slot="sidebar-content"
      data-sidebar="content"
      onScroll={(event) => {
        syncScrollEdges(event.currentTarget)
        onScroll?.(event)
      }}
      className={cn(
        "no-scrollbar flex min-h-0 flex-1 flex-col gap-0 overflow-x-hidden overflow-y-auto",
        className
      )}
      {...props}
    />
  )
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn(
        "group/sidebar-group relative flex w-full min-w-0 flex-col p-2",
        className
      )}
      {...props}
    />
  )
}

function SidebarGroupLabel({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div"> & React.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          // Local edit: its line closes in the icon rail, so the groups stand
          // together there; the letters are gone before it does.
          "flex h-8 shrink-0 items-center overflow-hidden rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground ring-sidebar-ring outline-hidden [transition:height_var(--transition-duration-200)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_var(--transition-duration-100)] group-has-data-[sidebar=group-action]/sidebar-group:pr-8 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:h-0 group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:[transition:height_var(--transition-duration-200)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_0ms] focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
          className
        ),
      },
      props
    ),
    render,
    state: {
      slot: "sidebar-group-label",
      sidebar: "group-label",
    },
  })
}

function SidebarGroupAction({
  className,
  render,
  ...props
}: useRender.ComponentProps<"button"> & React.ComponentProps<"button">) {
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        className: cn(
          "touch-hit absolute top-3.5 right-3 flex aspect-square w-5 cursor-pointer items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden [transition:transform_var(--transition-duration-150)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_var(--transition-duration-100),background-color_var(--transition-duration-150)_var(--ease-out),color_var(--transition-duration-150)_var(--ease-out)] group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100 not-disabled:not-aria-disabled:hover:bg-sidebar-accent not-disabled:not-aria-disabled:hover:text-sidebar-accent-foreground focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground [&>svg]:size-4 [&>svg]:shrink-0",
          className
        ),
      },
      props
    ),
    render,
    state: {
      slot: "sidebar-group-action",
      sidebar: "group-action",
    },
  })
}

function SidebarGroupContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full text-sm", className)}
      {...props}
    />
  )
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 pointer-coarse:gap-2 has-data-[size=sm]:pointer-coarse:gap-3",
        className
      )}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  )
}

// Active and hovered sidebar items share one fill (`bg-sidebar-accent`,
// docs/COLOR.md "Sidebars"); the bar at the menu's edge and the icon tell the
// open page (app/kit.css "The side menu's bar"). The bar lies outside the item,
// so a clip with room at that side cuts the rest, not `overflow`. Touch: a
// 40px hit area (`touch-hit`; nothing clips it, the label truncates itself)
// and 8px between the rows, so two never overlap.
const sidebarMenuButtonVariants = cva(
  "peer/menu-button group/menu-button touch-hit relative flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left text-sm font-medium whitespace-nowrap text-sidebar-foreground ring-sidebar-ring outline-hidden transition-[color,background-color,--menu-open,width,height,padding] duration-[var(--transition-duration-150),var(--transition-duration-150),var(--transition-duration-150),var(--transition-duration-200),var(--transition-duration-200),var(--transition-duration-200)] ease-out [clip-path:inset(-0.25rem_-0.25rem_-0.25rem_-3rem)] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-has-data-[sidebar=menu-badge]/menu-item:pr-9 group-data-[collapsible=icon]:pr-2 group-data-[collapsible=icon]:group-has-data-[sidebar=menu-action]/menu-item:pr-2 group-data-[collapsible=icon]:group-has-data-[sidebar=menu-badge]/menu-item:pr-2 group-data-[variant=floating]:rounded-md not-disabled:not-aria-disabled:not-data-active:hover:bg-sidebar-accent not-disabled:not-aria-disabled:not-data-active:hover:text-sidebar-accent-foreground focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) not-data-active:not-data-disclosure-toggle:aria-expanded:bg-sidebar-accent not-data-active:not-data-disclosure-toggle:aria-expanded:text-sidebar-accent-foreground pointer-coarse:[clip-path:none] not-data-active:not-data-disclosure-toggle:data-open:bg-sidebar-accent not-data-active:not-data-disclosure-toggle:data-open:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&>span:not(.sr-only)]:truncate [&>span:not(.sr-only)]:whitespace-nowrap group-data-[collapsible=icon]:[&>span:not(.sr-only)]:text-clip!",
  {
    variants: {
      variant: {
        default: "",
        outline:
          "border border-input bg-control bg-clip-border not-disabled:not-aria-disabled:not-data-active:hover:bg-control-hover focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo not-data-active:not-data-disclosure-toggle:aria-expanded:bg-control-hover not-data-active:not-data-disclosure-toggle:data-open:bg-control-hover data-active:bg-control-on data-active:not-focus-visible:border-control-set-line",
      },
      size: {
        default: "h-8 text-sm",
        sm: "h-7 px-2 py-1 text-xs",
        lg: "h-12 text-sm group-data-[collapsible=icon]:h-8! group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function SidebarMenuButton({
  render,
  isActive = false,
  variant = "default",
  size = "default",
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<"button"> &
  React.ComponentProps<"button"> & {
    isActive?: boolean
    tooltip?: string | React.ComponentProps<typeof TooltipContent>
  } & VariantProps<typeof sidebarMenuButtonVariants>) {
  const { isMobile, state } = useSidebar()
  const collapsible = React.useContext(SidebarCollapsibleContext)
  // Keep Tooltip + TooltipTrigger mounted across expanded/collapsed states so
  // the button DOM node never remounts mid-transition; disable unless the
  // desktop icon rail is actually collapsed so offcanvas/mobile never leak tooltips.
  const tooltipDisabled =
    state !== "collapsed" || isMobile || collapsible !== "icon"
  const comp = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        className: cn(sidebarMenuButtonVariants({ variant, size }), className),
        onPointerDown: openOnPress,
      },
      props
    ),
    render: !tooltip ? render : <TooltipTrigger render={render} />,
    state: {
      slot: "sidebar-menu-button",
      sidebar: "menu-button",
      variant,
      size,
      active: isActive,
    },
  })

  if (!tooltip) {
    return comp
  }

  const tooltipProps =
    typeof tooltip === "string" ? { children: tooltip } : tooltip

  return (
    <Tooltip disabled={tooltipDisabled}>
      {comp}
      <TooltipContent side="right" align="center" {...tooltipProps} />
    </Tooltip>
  )
}

function SidebarMenuAction({
  className,
  render,
  showOnHover = false,
  ...props
}: useRender.ComponentProps<"button"> &
  React.ComponentProps<"button"> & {
    showOnHover?: boolean
  }) {
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        className: cn(
          "touch-hit absolute top-1.5 right-1 flex aspect-square w-5 cursor-pointer items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-3.5 peer-data-[size=sm]/menu-button:top-1 not-disabled:not-aria-disabled:hover:bg-sidebar-accent not-disabled:not-aria-disabled:hover:text-sidebar-accent-foreground not-disabled:not-aria-disabled:peer-data-active/menu-button:hover:bg-sidebar-action-hover not-disabled:not-aria-disabled:peer-data-[variant=outline]/menu-button:peer-data-active/menu-button:hover:bg-selected focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground peer-data-active/menu-button:aria-expanded:bg-sidebar-action-hover peer-data-[variant=outline]/menu-button:peer-data-active/menu-button:aria-expanded:bg-selected [&>svg]:size-4 [&>svg]:shrink-0",
          showOnHover
            ? "[transition:transform_var(--transition-duration-150)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_0ms,background-color_var(--transition-duration-150)_var(--ease-out),color_var(--transition-duration-150)_var(--ease-out)] group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-active/menu-button:text-sidebar-accent-foreground aria-expanded:opacity-100 md:opacity-0"
            : "[transition:transform_var(--transition-duration-150)_var(--ease-out),opacity_var(--transition-duration-100)_var(--ease-out)_var(--transition-duration-100),background-color_var(--transition-duration-150)_var(--ease-out),color_var(--transition-duration-150)_var(--ease-out)]",
          "group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0! group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100",
          className
        ),
      },
      props
    ),
    render,
    state: {
      slot: "sidebar-menu-action",
      sidebar: "menu-action",
    },
  })
}

function SidebarMenuBadge({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      className={cn(
        "pointer-events-none absolute right-2 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums transition-opacity delay-100 duration-100 ease-out select-none group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100 peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-3.5 peer-data-[size=sm]/menu-button:top-1 peer-data-active/menu-button:text-sidebar-accent-foreground",
        className
      )}
      {...props}
    />
  )
}

function SidebarMenuSkeleton({
  className,
  showIcon = false,
  width = "70%",
  ...props
}: React.ComponentProps<"div"> & {
  showIcon?: boolean
  width?: string
}) {
  return (
    <div
      data-slot="sidebar-menu-skeleton"
      data-sidebar="menu-skeleton"
      className={cn("flex h-8 items-center gap-2 rounded-md px-2", className)}
      {...props}
    >
      {showIcon && (
        <Skeleton
          className="size-4 rounded-md"
          data-sidebar="menu-skeleton-icon"
        />
      )}
      <Skeleton
        className="h-4 max-w-(--skeleton-width) flex-1"
        data-sidebar="menu-skeleton-text"
        style={
          {
            "--skeleton-width": width,
          } as React.CSSProperties
        }
      />
    </div>
  )
}

function SidebarMenuSub({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu-sub"
      data-sidebar="menu-sub"
      className={cn(
        "mr-0 ml-3.5 flex min-w-0 translate-x-px flex-col gap-1 border-l border-sidebar-border py-0.5 pr-0 pl-2.5 group-data-[collapsible=icon]:hidden pointer-coarse:mt-2 pointer-coarse:gap-3",
        className
      )}
      {...props}
    />
  )
}

function SidebarMenuSubItem({
  className,
  ...props
}: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      className={cn("group/menu-sub-item relative", className)}
      {...props}
    />
  )
}

function SidebarMenuSubButton({
  render,
  size = "md",
  isActive = false,
  className,
  ...props
}: useRender.ComponentProps<"a"> &
  React.ComponentProps<"a"> & {
    size?: "sm" | "md"
    isActive?: boolean
  }) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      {
        className: cn(
          "touch-hit relative flex h-7 min-w-0 -translate-x-px cursor-pointer items-center gap-2 rounded-lg px-2 font-medium text-sidebar-foreground ring-sidebar-ring outline-hidden transition-[color,background-color,--menu-open] duration-150 ease-out [--menu-edge:2.0625rem] [clip-path:inset(-0.25rem_-0.25rem_-0.25rem_-3rem)] group-data-[collapsible=icon]:hidden group-data-[variant=floating]:rounded-md not-disabled:not-aria-disabled:not-data-active:hover:bg-sidebar-accent not-disabled:not-aria-disabled:not-data-active:hover:text-sidebar-accent-foreground focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) data-[size=md]:text-sm data-[size=sm]:text-xs pointer-coarse:[clip-path:none] data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0",
          className
        ),
        onPointerDown: openOnPress,
      },
      props
    ),
    render,
    state: {
      slot: "sidebar-menu-sub-button",
      sidebar: "menu-sub-button",
      size,
      active: isActive,
    },
  })
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useOptionalSidebar,
  useSidebar,
}
