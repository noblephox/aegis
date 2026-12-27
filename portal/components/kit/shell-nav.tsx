"use client"

import { Fragment, useEffect, useOptimistic, useRef, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronRightIcon } from "lucide-react"

import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { titleWhenCut } from "@/components/kit/cut-text"
import {
  arriveWithShell,
  hasPendingScrollRestore,
} from "@/components/kit/nav-trail"
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { num } from "@/lib/format"
import { showCurrentNavItem } from "@/lib/nav-in-view"
import { onPageOpening } from "@/lib/page-opening"
import { dismissShellOverlays } from "@/lib/shortcuts"
import { cn, normalizePath } from "@/lib/utils"

export type NavSubItem = {
  href: string
  label: string
}

export type NavItem = {
  href: string
  label: string
  /** A rendered icon, e.g. <BugIcon />. Elements cross the server/client line; components don’t. */
  icon?: React.ReactNode
  /**
   * A count that needs attention: failing jobs, drafts. Pass a plain `number`
   * (or `undefined` at zero) rather than a client React element returning `null`
   * (which stays truthy and leaves a phantom collapsed-rail dot).
   */
  badge?: React.ReactNode
  /**
   * What the badge counts, in words: "32 need attention". Read by screen
   * readers with the link, and shown in the icon rail's tooltip
   * ("Jobs · 32 need attention"), where the count itself is a dot.
   */
  badgeLabel?: React.ReactNode
  /** Optional nested links rendered inside a collapsible `SidebarMenuSub` rail. */
  children?: readonly NavSubItem[]
  /** Extra words the command palette can find this nav item by. */
  keywords?: readonly string[]
}

export type NavGroup = { label?: string; items: NavItem[] }

/**
 * The one active href: the longest nav link (top-level or nested child) the
 * path sits under. Sidebar links are sections; create, edit and detail pages
 * live under their section’s path (/jobs/new, /jobs/2041) and keep it lit.
 */
function useActiveHref(groups: NavGroup[], home: string) {
  const pathname = normalizePath(usePathname() ?? "")
  const normHome = normalizePath(home)
  const matches = (href: string) => {
    const normHref = normalizePath(href)
    return normHref === normHome
      ? pathname === normHref
      : pathname === normHref || pathname.startsWith(`${normHref}/`)
  }
  return groups
    .flatMap((group) =>
      group.items.flatMap((item) => [
        item.href,
        ...(item.children?.map((child) => child.href) ?? []),
      ])
    )
    .filter(matches)
    .sort((x, y) => y.length - x.length)[0]
}

/**
 * The pressed item, from the press until its page is there, so it goes from
 * pointed at to open in one step. The router's own transition holds it: it ends
 * in the commit that brings the page, however long that takes, wherever the
 * page redirects to and whatever is pressed meanwhile. Opened another way
 * (Back, the palette), the menu follows the address.
 */
function useOpeningHref() {
  const [openingHref, setOpeningHref] = useOptimistic<string | undefined>(
    undefined
  )
  const pressed = useRef<string | undefined>(undefined)
  useEffect(
    () => onPageOpening(() => setOpeningHref(pressed.current)),
    [setOpeningHref]
  )
  // The link opens its page within this event, right after its onClick.
  const onPress = (href: string) => {
    pressed.current = href
    queueMicrotask(() => {
      pressed.current = undefined
    })
  }
  return { openingHref, onPress }
}

/** Sidebar navigation. Real links, so middle-click and new-tab keep working. */
export function ShellNav({
  groups,
  home,
}: {
  groups: NavGroup[]
  home: string
}) {
  const activeHref = useActiveHref(groups, home)
  const { setOpenMobile } = useSidebar()
  const { openingHref, onPress } = useOpeningHref()

  // Another section, or the phone's sheet opening: its item comes into view.
  // A list already scrolled when this mounts was placed by the first-paint
  // script or moved by the reader: left alone.
  const navRef = useRef<HTMLElement>(null)
  const shownHref = useRef<string | undefined>(undefined)
  useIsomorphicLayoutEffect(() => {
    const list = navRef.current?.closest<HTMLElement>(
      '[data-slot="sidebar-content"]'
    )
    const first = shownHref.current === undefined
    if (!list || !activeHref || shownHref.current === activeHref) return
    shownHref.current = activeHref
    if (!first || !list.scrollTop) showCurrentNavItem(list)
  }, [activeHref])

  const visualActiveHref = openingHref ?? activeHref

  const openItem = (event: React.MouseEvent, href: string) => {
    setOpenMobile(false)
    if (!event.defaultPrevented) onPress(href)
  }

  return (
    <nav
      ref={navRef}
      aria-label="Main navigation"
      data-opening={openingHref ? "" : undefined}
      className="flex min-w-0 flex-col"
    >
      {groups.map((group, index) => (
        <SidebarGroup key={group.label ?? index}>
          {group.label ? (
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          ) : null}
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => {
                const subItems = item.children
                const childActive = Boolean(
                  subItems?.some((child) => child.href === visualActiveHref)
                )
                const committedActive = item.href === activeHref
                const visualActive = item.href === visualActiveHref
                const hasBadge =
                  item.badge !== undefined &&
                  item.badge !== null &&
                  item.badge !== false &&
                  item.badge !== 0 &&
                  item.badge !== "0" &&
                  !(typeof item.badge === "string" && item.badge.trim() === "")
                const badgeDisplay =
                  typeof item.badge === "number" ? num(item.badge) : item.badge
                const badgeText = hasBadge
                  ? (item.badgeLabel ?? badgeDisplay)
                  : null

                if (subItems && subItems.length > 0) {
                  return (
                    <Collapsible
                      key={item.href}
                      defaultOpen={visualActive || childActive}
                      className="group/collapsible"
                      render={<SidebarMenuItem />}
                    >
                      <CollapsibleTrigger
                        render={
                          <SidebarMenuButton
                            isActive={visualActive}
                            data-disclosure-toggle=""
                            tooltip={item.label}
                          />
                        }
                      >
                        {item.icon}
                        <span className="truncate whitespace-nowrap transition-opacity delay-100 duration-100 ease-out group-data-[collapsible=icon]:text-clip! group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100">
                          {item.label}
                        </span>
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="ml-auto size-3.5 shrink-0 text-muted-foreground transition-[color,rotate] duration-200 ease-out group-not-disabled/menu-button:group-not-aria-disabled/menu-button:group-hover/menu-button:text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden group-data-[open]/collapsible:rotate-90 group-data-active/menu-button:text-sidebar-accent-foreground"
                        />
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenuSub>
                          {subItems.map((sub) => {
                            const subCommitted = sub.href === activeHref
                            const subVisual = sub.href === visualActiveHref
                            return (
                              <SidebarMenuSubItem key={sub.href}>
                                <SidebarMenuSubButton
                                  isActive={subVisual}
                                  render={
                                    <Link
                                      href={sub.href}
                                      aria-current={
                                        subCommitted ? "page" : undefined
                                      }
                                      onClick={(event) =>
                                        openItem(event, sub.href)
                                      }
                                    />
                                  }
                                >
                                  <span>{sub.label}</span>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            )
                          })}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </Collapsible>
                  )
                }

                return (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={visualActive}
                      tooltip={
                        hasBadge
                          ? {
                              children: (
                                <>
                                  {item.label} · {badgeText}
                                </>
                              ),
                            }
                          : item.label
                      }
                      render={
                        // Static sidebar sections use Next.js default viewport
                        // prefetching so sidebar switches feel instant; polled row
                        // links keep IntentLink (prefetch on hover/focus).
                        <Link
                          href={item.href}
                          aria-label={
                            hasBadge
                              ? `${item.label}, ${badgeText}`
                              : item.label
                          }
                          aria-current={committedActive ? "page" : undefined}
                          onClick={(event) => openItem(event, item.href)}
                        />
                      }
                    >
                      {item.icon}
                      <span className="truncate whitespace-nowrap transition-opacity delay-100 duration-100 ease-out group-data-[collapsible=icon]:text-clip! group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100">
                        {item.label}
                      </span>
                      {hasBadge ? (
                        <span className="sr-only">, {badgeText}</span>
                      ) : null}
                    </SidebarMenuButton>
                    {hasBadge ? (
                      <>
                        <SidebarMenuBadge className="tabular-nums" aria-hidden>
                          {badgeDisplay}
                        </SidebarMenuBadge>
                        {/* The icon rail has no room for the count: anchor a dot to
                            the icon (left-5) and cross-fade so it never flies across
                            the button or overlaps the right-aligned badge. */}
                        <span
                          data-slot="sidebar-menu-dot"
                          aria-hidden
                          className="pointer-events-none absolute top-1 left-5 size-2 rounded-full bg-chart-warn opacity-0 ring-2 ring-sidebar transition-[opacity,box-shadow] delay-0 duration-100 ease-out group-data-[collapsible=icon]:opacity-100 group-data-[collapsible=icon]:delay-100 group-data-[collapsible=icon]:duration-100 peer-hover/menu-button:ring-sidebar-accent peer-data-active/menu-button:ring-sidebar-accent"
                        />
                      </>
                    ) : null}
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </nav>
  )
}

function decode(part: string) {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/**
 * Segments that are record ids, not static section words: digits, 8+ hex chars,
 * UUIDs, or prefixed record slugs (e.g. `run-0240`, `item-010`, `grp-us-ingest`,
 * `pol-eu-payments`, `str-01`). Held pending until `<SetCrumb>` names them so
 * breadcrumbs never flash a raw slug mid-flight during navigation.
 */
const ID_SEGMENT =
  /^(\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z][a-z0-9]{0,7}[-_][a-z0-9_-]*\d[a-z0-9_-]*|(?:grp|pol|str|run|item|job|rule|svc|usr|org|env|node|evt|req)-[a-z0-9-]+)$/i

/** What a not-found page calls itself in the trail (NotFoundCrumb). */
export const NOT_FOUND_CRUMB = "Not found"
/** How long the crumbs after a waiting name stay hidden with it. */
const NAME_WAIT_MS = 3000

/** Default names for path segments under a section. Anything else is shown decoded, as is. */
const SEGMENT_LABELS: Record<string, string> = { new: "New", edit: "Edit" }

/**
 * The top bar’s breadcrumb: group / section / sub-pages, built from the nav
 * and the path. /jobs/2041/edit reads “Operations / Jobs / 2041 / Edit”.
 * The group is a label; ancestors are muted links that brighten on hover
 * (never underlined) and the current page is a label. Drawn by `BreadcrumbTrail`.
 *
 * - A label of `""` hides that segment (a path part with no page of its
 *   own, e.g. `squads` in /reports/squads/6).
 * - An id segment (digits, a hex serial or hash of 8+ characters, a UUID)
 *   waits for the page to name it (SetCrumb) instead of flashing the raw id
 *   first: it holds its place, invisible, until named, and what follows it
 *   waits too, so "Edit" is never pushed aside by the name.
 * - Phones show the last crumb only; below lg the middle crumbs drop out.
 *   Each crumb carries its full text in `title` when it truncates.
 */
export function ShellBreadcrumb({
  groups,
  home,
  labels,
  parents = {},
  hidden = [],
}: {
  groups: NavGroup[]
  home: string
  labels?: Record<string, string>
  /** Ancestors to draw before a segment that the path skips (a stream
   *  under its group's report): SetCrumb `parents`. */
  parents?: Record<string, readonly { href: string; label: string }[]>
  /**
   * Segments or path prefixes with no page of their own, omitted from the
   * breadcrumb even when also named in `labels`:
   * - Bare segment (`"teams"`): hides that segment under any section.
   * - Path prefix (`"/reports/squads"`): hides only that exact path so a
   *   top-level `/squads` section stays visible.
   */
  hidden?: readonly string[]
}) {
  const pathname = usePathname()
  const activeHref = useActiveHref(groups, home)
  const match = groups
    .flatMap((g) =>
      g.items.flatMap((i) => [
        { group: g, item: { href: i.href, label: i.label } },
        ...(i.children?.map((c) => ({
          group: g,
          item: { href: c.href, label: c.label },
        })) ?? []),
      ])
    )
    .find((entry) => entry.item.href === activeHref)
  const group = match?.group
  const item = match?.item
  if (!group || !item) {
    // Unknown routes outside any nav section (e.g. /demo/nope) may still
    // register a crumb via <NotFoundCrumb /> or <SetCrumb />.
    const last = pathname.split("/").filter(Boolean).at(-1)
    if (last && labels && Object.hasOwn(labels, last) && labels[last] !== "") {
      return (
        <BreadcrumbTrail
          crumbs={[{ href: pathname, label: labels[last], pending: false }]}
        />
      )
    }
    return null
  }

  const hiddenSet = new Set(hidden.map((entry) => entry.toLowerCase()))
  const names = { ...SEGMENT_LABELS, ...labels }
  const normPathname = normalizePath(pathname)
  const normItemHref = normalizePath(item.href)
  const normHome = normalizePath(home)
  const rest =
    normItemHref === normHome
      ? []
      : normPathname.slice(normItemHref.length).split("/").filter(Boolean)
  const crumbs = [
    { href: item.href, label: item.label, pending: false },
    ...rest.flatMap((part, index) => {
      const href = `${normItemHref === "/" ? "" : normItemHref}/${rest.slice(0, index + 1).join("/")}`
      if (
        hiddenSet.has(part.toLowerCase()) ||
        hiddenSet.has(href.toLowerCase())
      )
        return []
      const named = Object.hasOwn(names, part)
      const label = named ? names[part] : decode(part)
      if (label === "") return []
      const before = Object.hasOwn(parents, part) ? parents[part] : []
      return [
        ...before.map((link) => ({ ...link, pending: false })),
        {
          href,
          label,
          // An id waits (invisible, width kept) for the page to name it
          // through SetCrumb, on first load and on client navigation alike,
          // so "1" or a certificate serial never flashes before its name.
          pending: !named && ID_SEGMENT.test(part),
        },
      ]
    }),
  ]

  return <BreadcrumbTrail group={group.label} crumbs={crumbs} />
}

export type Crumb = {
  href: string
  label: string
  /** Holds its place, invisible, until a page names it (SetCrumb). */
  pending?: boolean
}

/**
 * The breadcrumb as drawn: the group label, then the crumbs, the last one
 * the current page. ShellBreadcrumb builds the crumbs from the path; use
 * this directly only to show a trail outside the top bar (docs, previews).
 */
export function BreadcrumbTrail({
  group,
  crumbs,
}: {
  group?: string
  crumbs: Crumb[]
}) {
  const last = crumbs.length - 1
  // What follows a waiting name is hidden with it (lg: the middle crumbs are
  // shown there), but not for good: the page may be a 404, or have failed.
  const waitingAt = crumbs.findIndex((crumb) => crumb.pending)
  const waitingFor = crumbs[waitingAt]?.href
  const [overdue, setOverdue] = useState<string>()
  useEffect(() => {
    if (!waitingFor) return
    const timer = window.setTimeout(() => setOverdue(waitingFor), NAME_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [waitingFor])
  const waits = (index: number) =>
    waitingFor !== undefined &&
    waitingFor !== overdue &&
    crumbs[last].label !== NOT_FOUND_CRUMB &&
    index >= waitingAt &&
    "lg:invisible"
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap text-sm">
        {group ? (
          <>
            <BreadcrumbItem className="hidden shrink-0 whitespace-nowrap lg:inline-flex">
              {group}
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden lg:inline-flex" />
          </>
        ) : null}
        {crumbs.map((crumb, index) => {
          // Phones: the last crumb. Tablets: first and last. lg: all.
          const shown =
            index === last
              ? ""
              : index === 0
                ? "hidden sm:inline-flex"
                : "hidden lg:inline-flex"
          return (
            <Fragment key={crumb.href}>
              <BreadcrumbItem className={cn("min-w-0", shown, waits(index))}>
                {crumb.pending ? (
                  <span
                    className="invisible block min-w-0 truncate"
                    aria-hidden
                  >
                    {crumb.label}
                  </span>
                ) : index === last ? (
                  <BreadcrumbPage className="flex min-w-0 font-medium">
                    <PageCrumbText label={crumb.label} />
                  </BreadcrumbPage>
                ) : (
                  // An ancestor is a muted crumb that brightens on hover (no
                  // surface, no underline); the focus ring marks it for the
                  // keyboard. Touch: a 40px hit area (`touch-hit`), so the
                  // name is cut inside it, not by the link.
                  <BreadcrumbLink
                    render={<Link href={crumb.href} />}
                    className="touch-hit relative -mx-1 flex max-w-48 min-w-0 rounded-sm px-1 outline-none focus-visible:ring-3 focus-visible:ring-halo"
                  >
                    <span
                      className="min-w-0 truncate"
                      onPointerEnter={titleWhenCut(crumb.label)}
                    >
                      {crumb.label}
                    </span>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {index < last ? (
                <BreadcrumbSeparator
                  className={cn(
                    shown,
                    index + 1 === last &&
                      crumbs[index + 1]?.pending &&
                      "invisible",
                    waits(index + 1)
                  )}
                />
              ) : null}
              {index === 0 && crumbs.length > 2 ? (
                <>
                  <BreadcrumbItem className="hidden sm:inline-flex lg:hidden">
                    <BreadcrumbEllipsis />
                  </BreadcrumbItem>
                  <BreadcrumbSeparator
                    className={cn(
                      "hidden sm:inline-flex lg:hidden",
                      crumbs[last]?.pending && "invisible"
                    )}
                  />
                </>
              ) : null}
            </Fragment>
          )
        })}
      </BreadcrumbList>
    </Breadcrumb>
  )
}

/**
 * The current page's name. In "inventory_core · run-0238" the part after the
 * last dot is what tells one page from the next, so on a narrow top bar the
 * name before it is cut first, down to its dots, and that part only when it is
 * longer than the room.
 */
function PageCrumbText({ label }: { label: string }) {
  const at = label.lastIndexOf(" · ")
  const head = at > 0 ? label.slice(0, at) : label
  return (
    <>
      <span
        className={cn("truncate", at > 0 ? "min-w-4 shrink-[9999]" : "min-w-0")}
        onPointerEnter={titleWhenCut(label)}
      >
        {head}
      </span>
      {at > 0 ? (
        <span
          className="min-w-0 truncate whitespace-pre"
          onPointerEnter={titleWhenCut(label)}
        >
          {label.slice(at)}
        </span>
      ) : null}
    </>
  )
}

/**
 * A new page starts at the top. Next scrolls the window on navigation, but the
 * shell's content area is its own scroller, so reset it per pathname. Search
 * params (filters, page) keep their position.
 */
export function ShellScrollReset() {
  const pathname = usePathname()
  // The path focus and scroll were last handled for: the first load and
  // React's dev double-run of effects (same path) must not yank the reader
  // back to the top (clobbering early scroll or #hash anchors) or steal focus.
  const handled = useRef(pathname)
  useIsomorphicLayoutEffect(() => {
    const main = document.getElementById("main")
    const opened = handled.current !== pathname
    if (opened && !hasPendingScrollRestore(pathname)) {
      main?.scrollTo({ top: 0 })
    }
    arriveWithShell(pathname)
    if (!opened) return
    dismissShellOverlays("route")
    let observer: MutationObserver | null = null
    let giveUp = 0
    const frame = window.requestAnimationFrame(() => {
      // Marked here, not before: a cancelled frame (dev double-run) must
      // leave the path unhandled for the second run.
      handled.current = pathname
      const active = document.activeElement
      if (active && active !== document.body && main?.contains(active)) return
      const heading = main?.querySelector<HTMLElement>("h1")
      const target = heading ?? main
      if (!target) return
      if (target === heading && !heading.hasAttribute("tabindex"))
        heading.setAttribute("tabindex", "-1")
      target.focus({ preventScroll: true })
      if (heading || !main) return
      // A loading skeleton has no title yet: hand focus on to the h1 when
      // the page streams in, if the reader hasn't moved on meanwhile.
      observer = new MutationObserver(() => {
        const h1 = main.querySelector<HTMLElement>("h1")
        if (!h1) return
        observer?.disconnect()
        if (document.activeElement === main) {
          if (!h1.hasAttribute("tabindex")) h1.setAttribute("tabindex", "-1")
          h1.focus({ preventScroll: true })
        }
      })
      observer.observe(main, { childList: true, subtree: true })
      giveUp = window.setTimeout(() => observer?.disconnect(), 10_000)
    })
    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
      window.clearTimeout(giveUp)
    }
  }, [pathname])
  return null
}

/**
 * "Skip to content": invisible until focused, then a pill. Moves focus to
 * the page (its h1, else the scroller) without adding `#main` to the URL.
 */
export function SkipLink() {
  return (
    <button
      type="button"
      onClick={() => {
        const main = document.getElementById("main")
        const target = main?.querySelector<HTMLElement>("h1") ?? main
        if (!target) return
        if (target !== main && !target.hasAttribute("tabindex"))
          target.setAttribute("tabindex", "-1")
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: "nearest" })
      }}
      className="sr-only z-50 rounded-md border border-popup-line bg-popover bg-clip-border px-3 py-2 text-sm font-medium text-popover-foreground shadow-popup outline-hidden focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border-foreground focus:ring-2 focus:ring-foreground focus:outline-2 focus:outline-offset-2 focus:outline-popover"
    >
      Skip to content
    </button>
  )
}
