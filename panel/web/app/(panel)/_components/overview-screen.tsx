"use client"

import { useCallback, useState } from "react"
import { PlusIcon, RefreshCwIcon, ShieldCheckIcon } from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { Definition, DefinitionList } from "@/components/kit/definition"
import { Freshness } from "@/components/kit/freshness"
import { LinkButton } from "@/components/kit/link-button"
import { PageHeader } from "@/components/kit/page-header"
import { StatusBadge } from "@/components/kit/status-badge"
import { Tag } from "@/components/kit/tag"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { toast } from "@/components/ui/toast"
import { KpiStrip, KpiStripItem } from "@/components/widgets/kpi-strip"
import { aegisApi, type OverviewResponse } from "@/lib/aegis-api"
import { CADDY_HEALTH } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"

export function OverviewScreen({
  initial,
  initialAt,
}: {
  initial: OverviewResponse
  initialAt: number
}) {
  const [data, setData] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.overview()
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
      toast.add({
        title: "Caddy configuration synced and reloaded",
        type: "success",
      })
      const next = await aegisApi.overview()
      setData(next)
      setUpdatedAt(Date.now())
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }, [])

  const { counts } = data

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Overview"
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

      <KpiStrip>
        <KpiStripItem
          label="Caddy sites"
          value={num(counts.total_sites)}
          period={`${num(counts.managed_projects)} managed · ${num(counts.external_sites)} external`}
        />
        <KpiStripItem
          label="Managed auth"
          value={num(counts.protected_projects)}
          tone="ok"
          period={`${num(counts.public_projects)} public`}
        />
        <KpiStripItem
          label="Active users"
          value={num(counts.users_active)}
          period={`${num(counts.users_total)} total`}
        />
        <KpiStripItem
          label="Active tokens"
          value={num(counts.tokens_active)}
          period={`${num(counts.tokens_total)} total`}
        />
      </KpiStrip>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheckIcon
              className="size-4 text-muted-foreground"
              aria-hidden
            />
            Caddy & Scope Status
          </CardTitle>
        </CardHeader>
        <CardContent>
          <DefinitionList columns={3}>
            <Definition label="Caddy Admin API">
              <StatusBadge
                look={
                  data.caddy_reachable
                    ? CADDY_HEALTH.connected
                    : CADDY_HEALTH.unreachable
                }
              />
            </Definition>
            <Definition label="Aegis scope" valueClassName="font-mono">
              {data.scope || "—"}
            </Definition>
            <Definition label="Base domain" valueClassName="font-mono">
              {data.domain}
            </Definition>
            <Definition label="Panel hostname" valueClassName="font-mono">
              {data.panel_domain}
            </Definition>
            <Definition label="Panel mTLS groups">
              {data.panel_groups.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {data.panel_groups.map((g) => (
                    <Tag key={g}>{g}</Tag>
                  ))}
                </div>
              ) : (
                <StatusBadge
                  look={{
                    label: "Unrestricted (any cert in scope)",
                    tone: "warn",
                  }}
                />
              )}
            </Definition>
            <Definition label="Panel auth mode">
              <Tag>mTLS required</Tag>
            </Definition>
          </DefinitionList>
        </CardContent>
      </Card>
    </div>
  )
}
