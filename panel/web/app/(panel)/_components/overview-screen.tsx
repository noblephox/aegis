"use client"

import { useCallback, useState } from "react"
import {
  ActivityIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { CappedList } from "@/components/kit/capped-list"
import { Definition, DefinitionList } from "@/components/kit/definition"
import { Freshness } from "@/components/kit/freshness"
import { LinkButton } from "@/components/kit/link-button"
import { PageFrame } from "@/components/kit/page-frame"
import { PageHeader, Section } from "@/components/kit/page-header"
import { EmptyState } from "@/components/kit/states"
import { StatusBadge } from "@/components/kit/status-badge"
import { Tag } from "@/components/kit/tag"
import { Time } from "@/components/kit/time"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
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
    <PageFrame>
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
            <ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden />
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
                <Tag>Any valid cert</Tag>
              )}
            </Definition>
            <Definition label="Panel auth mode">
              <Tag>mTLS required</Tag>
            </Definition>
          </DefinitionList>
        </CardContent>
      </Card>

      <Section
        title="Recent activity"
        actions={
          <LinkButton href="/projects" variant="outline" size="sm">
            View projects
          </LinkButton>
        }
      >
        {data.recent_audit.length === 0 ? (
          <div className="surface">
            <EmptyState
              icon={ActivityIcon}
              title="No activity yet"
              description="Project, user, and token changes appear here."
            />
          </div>
        ) : (
          <CappedList
            items={data.recent_audit}
            cap={10}
            noun="events"
            getKey={(entry) => entry.id}
            renderItem={(entry) => (
              <Item>
                <ItemMedia>
                  <span
                    className="mt-1.5 size-2 rounded-full bg-info"
                    aria-hidden
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    <span className="font-mono text-xs">{entry.action}</span>
                    <span className="text-muted-foreground">·</span>
                    <span>{entry.target_name}</span>
                  </ItemTitle>
                  <ItemDescription>
                    {entry.actor}
                    {entry.detail ? ` — ${entry.detail}` : ""}
                  </ItemDescription>
                </ItemContent>
                <div className="shrink-0 text-xs text-muted-foreground">
                  <Time iso={entry.created_at} />
                </div>
              </Item>
            )}
          />
        )}
      </Section>
    </PageFrame>
  )
}
