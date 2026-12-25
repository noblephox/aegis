"use client"

import { usePathname } from "next/navigation"

import { useAshy, type CrumbLink } from "@/components/kit/ashy-context"
import {
  NOT_FOUND_CRUMB,
  ShellBreadcrumb,
  type NavGroup,
} from "@/components/kit/shell-nav"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

/**
 * Names a path segment in the top bar's breadcrumb from inside a page, e.g.
 * a record id with its name: `<SetCrumb segment="78" label="Nightly backup" />`.
 * Renders nothing; the name goes away when the page unmounts. Needs a
 * AshyProvider and `AppShell breadcrumb={<AshyBreadcrumb ... />}`.
 *
 * `parents`: the levels a nested page sits under that its path skips, drawn
 * before it, so the breadcrumb agrees with the page's back link:
 *
 *   <SetCrumb segment={stream.id} label={stream.name}
 *     parents={[{ href: `/reports/groups/${g.id}`, label: g.name }]} />
 */
export function SetCrumb({
  segment,
  label,
  parents,
}: {
  segment: string
  label: string
  parents?: readonly CrumbLink[]
}) {
  const { setCrumb } = useAshy()
  // One string, so a new array literal each render doesn't re-run the effect.
  const parentsKey = parents?.length ? JSON.stringify(parents) : ""
  // Before paint: on client navigation the raw segment (an id) never shows
  // for a frame before its name. Keep the label across detail <-> edit
  // transitions while the URL still contains `segment` (AshyProvider prunes
  // stale segments as soon as the pathname moves away).
  useIsomorphicLayoutEffect(() => {
    setCrumb(
      segment,
      label,
      parentsKey ? (JSON.parse(parentsKey) as CrumbLink[]) : undefined
    )
    return () => {
      const stillInPath =
        typeof window !== "undefined" &&
        window.location.pathname.split("/").filter(Boolean).includes(segment)
      if (!stillInPath) setCrumb(segment, null)
    }
  }, [segment, label, parentsKey, setCrumb])
  return null
}

/**
 * For not-found pages: names the address's last segment "Not found", so a
 * numeric id that no page will ever name does not leave an invisible
 * placeholder after a dangling chevron.
 */
export function NotFoundCrumb() {
  const pathname = usePathname()
  const last = pathname.split("/").filter(Boolean).at(-1)
  // The breadcrumb looks segments up as they appear in the path (raw).
  return last ? <SetCrumb segment={last} label={NOT_FOUND_CRUMB} /> : null
}

/**
 * The kit breadcrumb with the names pages registered through SetCrumb.
 * `hidden` lists path parts or exact paths that have no page of their own (a
 * region or grouping segment): `/reports/teams/6` with `hidden={["teams"]}` or
 * `hidden={["/reports/teams"]}` reads "Reports / <team>". Path entries
 * (starting with `/`) avoid colliding with top-level sections of the same name.
 */
export function AshyBreadcrumb({
  groups,
  home,
  labels,
  hidden = [],
}: {
  groups: NavGroup[]
  home: string
  labels?: Record<string, string>
  hidden?: readonly string[]
}) {
  const { crumbs, parents } = useAshy()
  return (
    <ShellBreadcrumb
      groups={groups}
      home={home}
      labels={{ ...labels, ...crumbs }}
      parents={parents}
      hidden={hidden}
    />
  )
}
