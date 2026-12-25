import { Suspense, type ComponentType } from "react"

import { CommandPalette } from "@/components/kit/command-palette"
import { CutText } from "@/components/kit/cut-text"
import { NavTrailRecorder } from "@/components/kit/nav-trail"
import { PageFrame } from "@/components/kit/page-frame"
import { PageOpening } from "@/components/kit/page-opening"

import {
  ShellBreadcrumb,
  ShellNav,
  ShellScrollReset,
  SkipLink,
  type NavGroup,
} from "@/components/kit/shell-nav"
import { SidebarAutoCollapse } from "@/components/kit/sidebar-auto-collapse"
import { ThemeSwitcher } from "@/components/kit/theme-switcher"
import { Separator } from "@/components/ui/separator"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import type { PaletteEntry } from "@/lib/commands"
import { cn } from "@/lib/utils"

export type { NavGroup, NavItem, NavSubItem } from "@/components/kit/shell-nav"

/**
 * The product icon: a Lucide icon or any custom SVG component accepting
 * `className` and `aria-hidden`.
 */
export type ProductIcon = ComponentType<{
  className?: string
  "aria-hidden"?: boolean | "true" | "false"
}>

/**
 * The shell every panel (and this showcase) uses: a sidebar headed by the
 * product's icon and name on one line, grouped navigation, an optional footer,
 * plus a slim top bar with the sidebar toggle, the breadcrumb, and page-wide
 * actions.
 *
 * - Mobile (`< 768px`, down to `375px` floor): off-canvas `Sheet` popover.
 * - Tablet & narrow desktop (`768px–1279px`): auto-folded to the 48px icon
 *   rail (`SidebarAutoCollapse`, configurable via `autoCollapseBelow`), giving
 *   `TabsList`, `FilterBar`, `MainAside`, and tables `+208px` of room; restored
 *   at `>= 1280px` (`xl`).
 * - Desktop (`>= 1280px` through ultrawide `1920/2560/3440px`): expanded 256px
 *   sidebar, collapsible via `⌘B` / Ctrl+B and persisted in `sidebar_state`.
 * - The page itself never scrolls: the shell is one screen tall and only the
 *   content under the top bar scrolls (`data-slot="main-scroll"`). So the top
 *   bar can't be dragged away by overscroll, and the scrollbar starts below it.
 * - `collapsible="offcanvas"` when nav items have no icons (docs).
 * - `commandPalette` mounts the ⌘K palette (CommandPalette) and its search
 *   button in the top bar: the nav, recent pages, the theme, and whatever
 *   the page registers with `useCommands`.
 */
export function AppShell({
  product,
  icon: Icon,
  logo,
  home = "/",
  nav,
  footer,
  actions,
  variant = "sidebar",
  collapsible = "icon",
  contained = true,
  defaultOpen = true,
  crumbs,
  breadcrumb,
  autoCollapse,
  autoCollapseBelow,
  commandPalette = false,
  paletteIndex,
  paletteIndexUrl,
  paletteCommandGroups,
  effects,
  children,
}: {
  /** The project's name, as it is spelled everywhere else. One line, no subtitle. */
  product: string
  /** Every project has one (docs/DESIGN_GUIDELINES.md › Icons). */
  icon: ProductIcon
  /** Optional full-bleed brand artwork URL (e.g. `"/logo.svg"`) rendered at 32px without the primary tile. */
  logo?: string
  home?: string
  nav: NavGroup[]
  /** Bottom of the sidebar, e.g. <OperatorBadge>. */
  footer?: React.ReactNode
  /** Right side of the top bar, before the appearance switcher. */
  actions?: React.ReactNode
  /** Sidebar framing: flat edge-to-edge `"sidebar"` (default), framed `"inset"` workspace, or `"floating"`. */
  variant?: "sidebar" | "inset" | "floating"
  collapsible?: "icon" | "offcanvas"
  /** Expanded on first render; pass the `sidebar_state` cookie to restore it. */
  defaultOpen?: boolean
  /** Names for path segments in the breadcrumb, e.g. { new: "New item" }. */
  crumbs?: Record<string, string>
  /**
   * Replaces the default breadcrumb, e.g. one whose segment names pages can
   * set at runtime (a detail page naming its numeric id).
   */
  breadcrumb?: React.ReactNode
  /**
   * Fold the sidebar across tablet and narrow-desktop widths (`768px` up to
   * `autoCollapseBelow - 1`, default `1279px`) so tab bars, toolbars, and
   * tables keep comfortable room. Default: on for the icon rail, off for
   * `offcanvas` (opt in with `true`).
   */
  autoCollapse?: boolean
  /** Viewport width (px) below which `autoCollapse` folds the sidebar (default `1280`). */
  autoCollapseBelow?: number
  /** ⌘K / Ctrl+K: the command palette, and its button in the top bar. */
  commandPalette?: boolean
  /** Extra static palette rows: a docs site's section headings (`PaletteEntry`). */
  paletteIndex?: readonly PaletteEntry[]
  /** Optional JSON endpoint lazily fetched the first time ⌘K opens. */
  paletteIndexUrl?: string
  /** Only page commands in these groups show in the palette; default all. */
  paletteCommandGroups?: readonly string[]
  /** Wrap children in PAGE_CONTAINER. Off for pages with their own column. */
  contained?: boolean
  /** Persistent layout-level helpers (e.g. command palette providers) rendered outside PageFrame. */
  effects?: React.ReactNode
  children: React.ReactNode
}) {
  const shouldAutoCollapse = autoCollapse ?? collapsible === "icon"
  return (
    <SidebarProvider
      defaultOpen={defaultOpen}
      data-auto-collapse={shouldAutoCollapse ? collapsible : undefined}
      // overflow-clip, not -hidden: a hidden box is still a scroll container,
      // so a #hash jump would scroll it (and the top bar off screen) as well
      // as #main. A clipped box can't scroll; only #main does.
      className="h-dvh overflow-clip"
    >
      {/* The skip link is invisible until focused, then a pill: not clickable text. */}
      <SkipLink />
      {shouldAutoCollapse ? (
        <SidebarAutoCollapse below={autoCollapseBelow} />
      ) : null}
      <Sidebar variant={variant} collapsible={collapsible}>
        {/* S-05 rhythm: constant py-3.5 (61px, taller than the 50px right header)
            in both expanded and collapsed states (px-4 -> px-2 in icon rail).
            Scroll-aware hairlines fade in only when nav items overflow. */}
        <SidebarHeader className="justify-center">
          <ProductMark product={product} icon={Icon} logo={logo} />
        </SidebarHeader>
        <SidebarContent className="py-2">
          <ShellNav groups={nav} home={home} />
        </SidebarContent>
        {footer ? <SidebarFooter>{footer}</SidebarFooter> : null}
        {/* No SidebarRail: the sidebar folds only from the top bar's toggle
            (or ⌘B), never from a hover strip along its edge. */}
      </Sidebar>
      {/* min-w-0: a flex item, or wide code and tables would widen the page. */}
      <SidebarInset
        className={cn(
          "h-dvh min-w-0 overflow-clip",
          variant === "inset" &&
            "md:peer-data-[variant=inset]:h-[calc(100dvh-1rem)] md:peer-data-[variant=inset]:ring-1 md:peer-data-[variant=inset]:ring-border"
        )}
      >
        <header className="relative flex h-(--shell-bar-h) shrink-0 items-center gap-2 border-b border-shell-line bg-shell-bar px-3">
          {/* 32px like every other top-bar control (theme toggle, actions). */}
          <SidebarTrigger />
          <Separator
            orientation="vertical"
            className="mr-1 has-[+[data-slot=shell-actions]]:hidden data-vertical:h-4 data-vertical:self-center"
          />
          {breadcrumb ?? (
            <ShellBreadcrumb groups={nav} home={home} labels={crumbs} />
          )}
          {/* Touch: 8px apart, so the icons' 40px hit areas don't overlap. */}
          <div
            data-slot="shell-actions"
            className="ml-auto flex shrink-0 items-center gap-1 pointer-coarse:gap-2"
          >
            {commandPalette ? (
              <CommandPalette
                nav={nav}
                index={paletteIndex}
                indexUrl={paletteIndexUrl}
                commandGroups={paletteCommandGroups}
              />
            ) : null}
            {actions}
            <ThemeSwitcher />
          </div>
          <PageOpening />
        </header>
        <ShellScrollReset />
        {effects}
        {/* The "Back to ..." trail and toasts closing on page change; it reads
            the search params, so it waits in its own Suspense boundary. */}
        <Suspense fallback={null}>
          <NavTrailRecorder />
        </Suspense>
        {/* The one scroller. Focusable, so the skip link lands where arrow keys scroll.
            kit.css [data-slot=main-scroll] sets its gutter and overscroll. */}
        {/* The box around it is as wide as the page area with the scrollbar's
            lane, so PAGE_CONTAINER can tell how wide that lane is. */}
        <div className="@container/page flex min-h-0 flex-1 flex-col">
          <main
            id="main"
            data-slot="main-scroll"
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-y-auto outline-none"
          >
            <PageFrame
              contained={contained}
              className={cn(contained && PAGE_CONTAINER)}
            >
              {children}
            </PageFrame>
          </main>
        </div>
        {/* The footer band under the scroller: a page's FormBar moves here,
            so it never scrolls or bounces, and the scrollbar ends above it.
            `relative`: a table's BulkBar floats above it, centred on it. */}
        <div
          id="shell-foot"
          data-slot="shell-foot"
          className="relative shrink-0"
        />
      </SidebarInset>
    </SidebarProvider>
  )
}

/**
 * The sidebar's header: the product icon on a primary tile and the name on one
 * line. A label, not a link: the nav's first item already goes home. In the
 * icon rail only the tile shows.
 */
export function ProductMark({
  product,
  icon: Icon,
  logo,
}: {
  product: string
  icon: ProductIcon
  /** Optional full-bleed brand artwork URL (e.g. `"/logo.svg"`) rendered at 32px without the primary tile. */
  logo?: string
}) {
  return (
    <div className="flex h-8 min-w-0 items-center gap-2.5 overflow-hidden">
      {logo ? (
        <span className="flex aspect-square size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg">
          {/* eslint-disable-next-line @next/next/no-img-element -- static local SVG brand mark */}
          <img
            src={logo}
            alt=""
            aria-hidden
            className="size-8 object-contain"
          />
        </span>
      ) : (
        <span className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Icon className="size-4.5" aria-hidden />
        </span>
      )}
      <CutText
        // The product's name, never machine-translated.
        data-slot="sidebar-brand-label"
        translate="no"
        className="min-w-0 font-heading text-base font-semibold tracking-tight transition-opacity delay-100 duration-100 ease-out group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:text-clip! group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100"
      >
        {product}
      </CutText>
    </div>
  )
}

/**
 * Every panel page sits in this column. One margin on all four sides, the same
 * as the gap between blocks: 24px, 16px on phones. Inside `@container/page`,
 * the lane kept free for the scrollbar counts as part of the right margin
 * (`100cqw` is the page area with the lane, `100%` without it) up to 96rem,
 * and splits symmetrically above 96rem so ultrawide content stays centered
 * with `FormBar`. Outside `@container/page`, plain symmetric `p-4 sm:p-6`
 * applies without collapsing.
 */
// 96rem, so a 1536/1920 screen is used (two-column detail pages) instead of
// a narrow column with a hole on the right. Prose keeps its own max-w-prose.
// [&>*]:min-w-0: grid items default to min-width:auto, so a page whose
// content has a wide min-content (a table, a long mono line) would push past
// the gutter on phones instead of shrinking to the column.
export const PAGE_CONTAINER =
  "mx-auto grid w-full max-w-[96rem] gap-6 p-(--page-px) @max-[96rem]/page:pr-[max(0px,calc(var(--page-px)+100%-100cqw))] @min-[96rem]/page:pl-[calc(var(--page-px)+max(0px,100cqw-96rem)/2-max(0px,100%-96rem)/2)] @min-[96rem]/page:pr-[max(0px,calc(var(--page-px)+100%-100cqw+max(0px,100cqw-96rem)/2-max(0px,100%-96rem)/2))] [&>*]:min-w-0"
