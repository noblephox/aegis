"use client"

import { useCallback, useMemo, useState } from "react"
import { PlusIcon, UsersIcon } from "lucide-react"

import { InlineSecret } from "@/app/(panel)/_components/inline-secret"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { FilterBar } from "@/components/kit/filter-bar"
import { Freshness } from "@/components/kit/freshness"
import { LinkButton } from "@/components/kit/link-button"
import { PageHeader } from "@/components/kit/page-header"
import { SearchInput } from "@/components/kit/search-input"
import { EmptyState } from "@/components/kit/states"
import { StatusBadge } from "@/components/kit/status-badge"
import { Time } from "@/components/kit/time"
import { toast } from "@/components/ui/toast"
import { aegisApi, type UserRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"

export function UsersScreen({
  initial,
  initialAt,
}: {
  initial: UserRecord[]
  initialAt: number
}) {
  const [users, setUsers] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)
  const [search, setSearch] = useState("")

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.users()
      setUsers(next.users)
      setUpdatedAt(Date.now())
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    } finally {
      setRefreshing(false)
    }
  }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.login.toLowerCase().includes(q) ||
        u.note.toLowerCase().includes(q)
    )
  }, [users, search])

  const columns = useMemo<Columns<UserRecord>>(
    () => [
      {
        accessorKey: "name",
        header: "User",
        meta: { grow: 1.3, minWidth: 180 },
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="truncate font-medium">{row.original.name}</div>
            {row.original.note ? (
              <div className="truncate text-xs text-muted-foreground">
                {row.original.note}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        accessorKey: "login",
        header: "Login",
        meta: { width: "w-36" },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs">
            {row.original.login}
          </span>
        ),
      },
      {
        id: "password",
        header: "Password",
        meta: { width: "w-56" },
        enableSorting: false,
        cell: ({ row }) => (
          <InlineSecret
            hasSecret={row.original.has_secret}
            label={`password for ${row.original.login}`}
            onReveal={async () =>
              (await aegisApi.revealUserSecret(row.original.id)).secret
            }
          />
        ),
      },
      {
        accessorKey: "enabled",
        header: "Status",
        meta: { width: "w-28" },
        cell: ({ row }) => (
          <StatusBadge
            look={
              row.original.enabled
                ? ACCOUNT_STATUS.active
                : ACCOUNT_STATUS.disabled
            }
          />
        ),
      },
      {
        accessorKey: "project_count",
        header: "Projects",
        meta: { width: "w-24", align: "end" },
        cell: ({ row }) => num(row.original.project_count),
      },
      {
        accessorKey: "last_auth_at",
        header: "Last auth",
        meta: { width: "w-36" },
        cell: ({ row }) => <Time iso={row.original.last_auth_at} />,
      },
    ],
    []
  )

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Users"
        freshness={
          <Freshness
            updatedAt={updatedAt}
            loading={refreshing}
            onRefresh={refresh}
          />
        }
        actions={
          <LinkButton href="/users/new">
            <PlusIcon data-icon="inline-start" aria-hidden />
            New user
          </LinkButton>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(u) => u.id}
        rowHref={(u) => `/users/${u.id}`}
        rowLabel={(u) => `Edit ${u.login}`}
        loading={refreshing}
        filters={
          <FilterBar
            active={search.trim() ? 1 : 0}
            onClear={() => setSearch("")}
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter users by name or login..."
                aria-label="Filter users"
              />
            }
          />
        }
        empty={
          <EmptyState
            icon={UsersIcon}
            title="No users yet"
            description="Create a login and password account to grant HTTP Basic Auth access to projects."
            action={
              <LinkButton href="/users/new">
                <PlusIcon data-icon="inline-start" aria-hidden />
                New user
              </LinkButton>
            }
          />
        }
      />
    </div>
  )
}
