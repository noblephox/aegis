"use client"

import { useCallback, useMemo, useState } from "react"
import { KeyRoundIcon, PlusIcon } from "lucide-react"

import { InlineSecret } from "@/app/(panel)/_components/inline-secret"
import { useNow } from "@/components/kit/ashy-context"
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
import { aegisApi, type TokenRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS, tokenState } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"

export function TokensScreen({
  initial,
  initialAt,
}: {
  initial: TokenRecord[]
  initialAt: number
}) {
  const nowIso = useNow()
  const nowMs = nowIso ? Date.parse(nowIso) : 0
  const [tokens, setTokens] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)
  const [search, setSearch] = useState("")

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.tokens()
      setTokens(next.tokens)
      setUpdatedAt(Date.now())
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    } finally {
      setRefreshing(false)
    }
  }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return tokens
    return tokens.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.prefix.toLowerCase().includes(q) ||
        t.note.toLowerCase().includes(q)
    )
  }, [tokens, search])

  const columns = useMemo<Columns<TokenRecord>>(
    () => [
      {
        accessorKey: "name",
        header: "Token",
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
        id: "value",
        header: "Secret",
        meta: { width: "w-60" },
        enableSorting: false,
        cell: ({ row }) => (
          <InlineSecret
            hasSecret={row.original.has_secret}
            fallback={`${row.original.prefix}...`}
            label={`token ${row.original.name}`}
            onReveal={async () =>
              (await aegisApi.revealTokenSecret(row.original.id)).secret
            }
          />
        ),
      },
      {
        id: "status",
        header: "Status",
        meta: { width: "w-28" },
        cell: ({ row }) => {
          const state = tokenState(
            row.original.enabled,
            row.original.expires_at,
            nowMs
          )
          return <StatusBadge look={ACCOUNT_STATUS[state]} />
        },
      },
      {
        accessorKey: "project_count",
        header: "Projects",
        meta: { width: "w-24", align: "end" },
        cell: ({ row }) => num(row.original.project_count),
      },
      {
        accessorKey: "expires_at",
        header: "Expires",
        meta: { width: "w-32" },
        cell: ({ row }) => (
          <Time iso={row.original.expires_at} mode="day" empty="Never" />
        ),
      },
      {
        accessorKey: "last_used_at",
        header: "Last used",
        meta: { width: "w-32" },
        cell: ({ row }) => <Time iso={row.original.last_used_at} />,
      },
    ],
    [nowMs]
  )

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Tokens"
        freshness={
          <Freshness
            updatedAt={updatedAt}
            loading={refreshing}
            onRefresh={refresh}
          />
        }
        actions={
          <LinkButton href="/tokens/new">
            <PlusIcon data-icon="inline-start" aria-hidden />
            New token
          </LinkButton>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(t) => t.id}
        rowHref={(t) => `/tokens/${t.id}`}
        rowLabel={(t) => `Edit ${t.name}`}
        loading={refreshing}
        filters={
          <FilterBar
            active={search.trim() ? 1 : 0}
            onClear={() => setSearch("")}
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter tokens by name or prefix..."
                aria-label="Filter tokens"
              />
            }
          />
        }
        empty={
          <EmptyState
            icon={KeyRoundIcon}
            title="No tokens yet"
            description="Create a Bearer / Aegis-Token credential to authenticate scripts, CI jobs, or services."
            action={
              <LinkButton href="/tokens/new">
                <PlusIcon data-icon="inline-start" aria-hidden />
                New token
              </LinkButton>
            }
          />
        }
      />
    </div>
  )
}
