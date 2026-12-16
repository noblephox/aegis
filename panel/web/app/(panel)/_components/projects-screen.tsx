"use client"

import { useCallback, useMemo, useState } from "react"
import {
  GlobeIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  RefreshCwIcon,
  ShieldIcon,
  Trash2Icon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { FilterBar, FilterField } from "@/components/kit/filter-bar"
import { Freshness } from "@/components/kit/freshness"
import { LinkButton } from "@/components/kit/link-button"
import { MultiSelect, type SelectOption } from "@/components/kit/multi-select"
import { PageFrame } from "@/components/kit/page-frame"
import { PageHeader } from "@/components/kit/page-header"
import { RowMenu, type RowMenuItem } from "@/components/kit/row-menu"
import { SearchInput } from "@/components/kit/search-input"
import { EmptyState } from "@/components/kit/states"
import { StatusBadge } from "@/components/kit/status-badge"
import { Tag } from "@/components/kit/tag"
import { toast } from "@/components/ui/toast"
import {
  aegisApi,
  type ManagedProject,
  type ProjectsListResponse,
} from "@/lib/aegis-api"
import { SITE_STATUS } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"

type SiteRow = {
  id: string
  kind: "panel" | "managed" | "external"
  name: string
  domain: string
  upstream: string
  enabled: boolean
  authSummary: string[]
  authCategory: "protected" | "public" | "panel" | "external"
  managed?: ManagedProject
}

function authBadgesForManaged(p: ManagedProject): string[] {
  if (p.auth_mode === "public") return ["Public"]
  const parts: string[] = []
  if (p.mtls_enabled) {
    parts.push(
      p.mtls_groups.length > 0
        ? `mTLS: ${p.mtls_groups.join(", ")}`
        : "mTLS: any group"
    )
  }
  if (p.users_enabled) {
    const n = p.user_ids.length
    parts.push(`${n} ${n === 1 ? "user" : "users"}`)
  }
  if (p.tokens_enabled) {
    const n = p.token_ids.length
    parts.push(`${n} ${n === 1 ? "token" : "tokens"}`)
  }
  return parts
}

export function ProjectsScreen({
  initial,
  initialAt,
}: {
  initial: ProjectsListResponse
  initialAt: number
}) {
  const [data, setData] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)
  const [search, setSearch] = useState("")
  const [sourceFilter, setSourceFilter] = useState<string[]>([])
  const [deleting, setDeleting] = useState<ManagedProject | null>(null)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.projects()
      setData(next)
      setUpdatedAt(Date.now())
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    } finally {
      setRefreshing(false)
    }
  }, [])

  const reloadCaddy = useCallback(async () => {
    try {
      await aegisApi.reloadCaddy()
      toast.add({ title: "Caddy reloaded", type: "success" })
      await refresh()
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }, [refresh])

  const toggleEnabled = useCallback(
    async (project: ManagedProject) => {
      try {
        await aegisApi.updateProject(project.id, {
          name: project.name,
          domain: project.domain,
          upstream: project.upstream,
          enabled: !project.enabled,
          auth_mode: project.auth_mode,
          mtls_enabled: project.mtls_enabled,
          mtls_groups: project.mtls_groups,
          mtls_match: project.mtls_match,
          users_enabled: project.users_enabled,
          tokens_enabled: project.tokens_enabled,
          user_ids: project.user_ids,
          token_ids: project.token_ids,
          note: project.note,
        })
        toast.add({
          title: project.enabled
            ? `Disabled ${project.domain}`
            : `Enabled ${project.domain}`,
          type: "success",
        })
        await refresh()
      } catch (err) {
        toast.add({ title: describeError(err), type: "error" })
      }
    },
    [refresh]
  )

  const confirmDelete = useCallback(async () => {
    if (!deleting) return
    await aegisApi.deleteProject(deleting.id)
    toast.add({ title: `Deleted ${deleting.domain}`, type: "success" })
    setDeleting(null)
    await refresh()
  }, [deleting, refresh])

  const allRows = useMemo<SiteRow[]>(() => {
    const rows: SiteRow[] = []

    rows.push({
      id: "system:panel",
      kind: "panel",
      name: "Aegis Panel",
      domain: data.panel.domain,
      upstream: data.panel.upstream,
      enabled: true,
      authSummary: [
        data.panel.groups.length > 0
          ? `mTLS: ${data.panel.groups.join(", ")}`
          : "mTLS: any group",
      ],
      authCategory: "panel",
    })

    for (const p of data.managed) {
      rows.push({
        id: p.id,
        kind: "managed",
        name: p.name,
        domain: p.domain,
        upstream: p.upstream,
        enabled: p.enabled,
        authSummary: authBadgesForManaged(p),
        authCategory: p.auth_mode,
        managed: p,
      })
    }

    for (const ext of data.external) {
      rows.push({
        id: `external:${ext.domain}`,
        kind: "external",
        name: "External Caddyfile site",
        domain: ext.domain,
        upstream: ext.upstreams.join(", ") || "—",
        enabled: true,
        authSummary: [ext.has_aegis ? "Caddy aegis" : "Manual Caddyfile"],
        authCategory: "external",
      })
    }

    return rows
  }, [data])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return allRows.filter((row) => {
      if (sourceFilter.length > 0 && !sourceFilter.includes(row.kind)) {
        return false
      }
      if (!q) return true
      return (
        row.domain.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.upstream.toLowerCase().includes(q)
      )
    })
  }, [allRows, search, sourceFilter])

  const sourceOptions = useMemo<SelectOption[]>(() => {
    const counts = { managed: 0, external: 0, panel: 0 }
    for (const r of allRows) counts[r.kind] += 1
    return [
      { value: "managed", label: "Managed", count: counts.managed },
      { value: "external", label: "Caddyfile", count: counts.external },
      { value: "panel", label: "Panel", count: counts.panel },
    ]
  }, [allRows])

  const columns = useMemo<Columns<SiteRow>>(
    () => [
      {
        accessorKey: "domain",
        header: "Site",
        meta: { grow: 1.4, minWidth: 220 },
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-0">
              <div className="truncate font-mono text-sm font-medium">
                {item.domain}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {item.name}
              </div>
            </div>
          )
        },
      },
      {
        accessorKey: "upstream",
        header: "Upstream",
        meta: { width: "w-48" },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {row.original.upstream}
          </span>
        ),
      },
      {
        id: "access",
        header: "Access policy",
        meta: { grow: 1.2, minWidth: 200 },
        cell: ({ row }) => (
          <div className="flex flex-wrap items-center gap-1">
            {row.original.authSummary.map((label) => (
              <Tag key={label}>{label}</Tag>
            ))}
          </div>
        ),
      },
      {
        id: "source",
        header: "Status",
        meta: { width: "w-28" },
        cell: ({ row }) => {
          const item = row.original
          if (item.kind === "panel") {
            return <StatusBadge look={SITE_STATUS.panel} />
          }
          if (item.kind === "external") {
            return <StatusBadge look={SITE_STATUS.external} />
          }
          return (
            <StatusBadge
              look={item.enabled ? SITE_STATUS.active : SITE_STATUS.disabled}
            />
          )
        },
      },
      {
        id: "actions",
        header: "",
        meta: { width: "w-14", align: "end" },
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original
          if (!item.managed) return null
          const managed = item.managed
          const menuItems: RowMenuItem[] = [
            {
              label: "Edit project",
              icon: PencilIcon,
              href: `/projects/${managed.id}`,
            },
            {
              label: managed.enabled ? "Disable site" : "Enable site",
              icon: PowerIcon,
              onSelect: () => toggleEnabled(managed),
            },
            {
              label: "Delete project",
              icon: Trash2Icon,
              destructive: "dialog",
              onSelect: () => setDeleting(managed),
            },
          ]
          return (
            <RowMenu
              label={`Actions for ${managed.domain}`}
              items={menuItems}
            />
          )
        },
      },
    ],
    [toggleEnabled]
  )

  const activeFilterCount =
    (search.trim() ? 1 : 0) + (sourceFilter.length > 0 ? 1 : 0)

  return (
    <PageFrame>
      <PageHeader
        title="Projects"
        freshness={
          <Freshness
            updatedAt={updatedAt}
            loading={refreshing}
            onRefresh={refresh}
          />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={reloadCaddy}
            >
              Reload Caddy
            </ActionButton>
            <LinkButton href="/projects/new">
              <PlusIcon data-icon="inline-start" aria-hidden />
              New project
            </LinkButton>
          </div>
        }
      />

      <DataTable
        data={filteredRows}
        columns={columns}
        getRowId={(r) => r.id}
        rowHref={(r) => (r.managed ? `/projects/${r.managed.id}` : "")}
        rowLabel={(r) => r.domain}
        loading={refreshing}
        filters={
          <FilterBar
            active={activeFilterCount}
            onClear={() => {
              setSearch("")
              setSourceFilter([])
            }}
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter by domain or upstream..."
                aria-label="Filter projects"
              />
            }
          >
            <FilterField
              id="source-filter"
              label="Source"
              active={sourceFilter.length > 0}
              onClear={() => setSourceFilter([])}
            >
              <MultiSelect
                id="source-filter"
                labelledBy="source-filter-label"
                icon={<ShieldIcon aria-hidden />}
                options={sourceOptions}
                value={sourceFilter}
                onChange={setSourceFilter}
                placeholder="All sources"
                noun="sources"
              />
            </FilterField>
          </FilterBar>
        }
        empty={
          <EmptyState
            icon={GlobeIcon}
            title="No Caddy sites found"
            description="Create a managed project to route a domain and configure access control."
            action={
              <LinkButton href="/projects/new">
                <PlusIcon data-icon="inline-start" aria-hidden />
                New project
              </LinkButton>
            }
          />
        }
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={deleting ? `Delete ${deleting.domain}?` : "Delete project?"}
        description="This removes the site from Caddy and reloads the proxy immediately."
        action="Delete project"
        onConfirm={confirmDelete}
      />
    </PageFrame>
  )
}
