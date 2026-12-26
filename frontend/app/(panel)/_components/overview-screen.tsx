"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CircleCheckIcon,
  DownloadIcon,
  FolderLockIcon,
  FolderXIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  UserXIcon,
  type LucideIcon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { useNow } from "@/components/kit/ashy-context";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { Facts } from "@/components/kit/facts";
import { CardStack } from "@/components/kit/layout";
import { PageHeader } from "@/components/kit/page-header";
import {
  StatusBadge,
  StatusText,
  defineStatuses,
  type StatusLook,
} from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
import { ItemList } from "@/components/widgets/item-list";
import { KpiCard, KpiCardGrid } from "@/components/widgets/kpi-card";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  aegisApi,
  type AegisProject,
  type AegisUser,
  type StatusResponse,
} from "@/lib/aegis-api";
import { describeError } from "@/lib/api";
import {
  CA_WARN_DAYS,
  daysLeft,
  expiryPhrase,
  expiryState,
  expiryTone,
  needsRenewal,
  shortLeft,
} from "@/lib/expiry";
import { day, num } from "@/lib/format";
import { toast } from "@/components/ui/toast";

const HEALTH = defineStatuses({
  ok: { tone: "ok", label: "Connected" },
  down: { tone: "danger", label: "Unreachable" },
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
  active: { tone: "ok", label: "Active" },
  retiring: { tone: "warn", label: "Retiring (grace)" },
});

const ATTENTION = defineStatuses({
  disabled: { tone: "neutral", label: "Disabled" },
  lockout: { tone: "danger", label: "Blocks everyone" },
});

type AttentionItem = {
  key: string;
  icon: LucideIcon;
  title: string;
  detail: string;
  look: StatusLook;
  href: string;
  /** Sort: danger first, then warn, then neutral; sooner expiry first. */
  rank: number;
};

const TONE_RANK = { danger: 0, warn: 1, info: 2, ok: 3, neutral: 4 } as const;

/** Badge for an expiry: "Expired" or "12d left", in the expiry's tone. */
function expiryLook(
  iso: string,
  now: string | null,
  warnDays?: number,
): StatusLook {
  const state = expiryState(iso, now, warnDays);
  return {
    tone: expiryTone(state),
    label: state === "expired" ? "Expired" : `${shortLeft(iso, now)} left`,
  };
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Everything on the server that is broken or about to break: credentials
 * and the Root CA near expiry, disabled projects and users, and protected
 * projects whose policy lets nobody in.
 */
function attentionItems(
  status: StatusResponse,
  users: AegisUser[],
  projects: AegisProject[],
  now: string | null,
): AttentionItem[] {
  const items: AttentionItem[] = [];
  const rank = (look: StatusLook, days: number | null = null) =>
    TONE_RANK[look.tone] * 100_000 + (days ?? 50_000);

  for (const k of status.ca_keys) {
    const state = expiryState(k.not_after, now, CA_WARN_DAYS);
    if (!needsRenewal(state)) continue;
    const look = expiryLook(k.not_after, now, CA_WARN_DAYS);
    items.push({
      key: `ca-${k.id}`,
      icon: ShieldAlertIcon,
      title: `${k.role === "retiring" ? "Retiring" : "Active"} Root CA ${state === "expired" ? "has expired" : "expires soon"}`,
      detail: `${sentence(expiryPhrase(k.not_after, now))} (${day(k.not_after, now ?? undefined)}) · serial ${k.serial.slice(0, 16)}`,
      look,
      href: "#root-ca",
      rank: rank(look, daysLeft(k.not_after, now)),
    });
  }

  for (const u of users) {
    const href = `/users/${encodeURIComponent(u.username)}`;
    if (!u.enabled) {
      items.push({
        key: `user-${u.id}-disabled`,
        icon: UserXIcon,
        title: u.username,
        detail: "User is disabled: every credential is refused",
        look: ATTENTION.disabled,
        href,
        rank: rank(ATTENTION.disabled),
      });
      // A disabled user's expiring credentials let nobody in either way.
      continue;
    }
    const creds: [string, string, string | null | undefined][] = [
      ["mtls", "mTLS certificate", u.mtls?.not_after],
      ["token", "API token", u.token?.expires_at],
    ];
    for (const [kind, noun, iso] of creds) {
      if (!iso || !needsRenewal(expiryState(iso, now))) continue;
      const look = expiryLook(iso, now);
      items.push({
        key: `user-${u.id}-${kind}`,
        icon: kind === "mtls" ? ShieldCheckIcon : KeyRoundIcon,
        title: u.username,
        detail: `${noun} ${expiryPhrase(iso, now)} (${day(iso, now ?? undefined)})`,
        look,
        href,
        rank: rank(look, daysLeft(iso, now)),
      });
    }
  }

  for (const p of projects) {
    const href = `/projects/${p.id}`;
    if (!p.enabled) {
      items.push({
        key: `project-${p.id}-disabled`,
        icon: FolderXIcon,
        title: p.name,
        detail: `Project is disabled · ${p.domain}`,
        look: ATTENTION.disabled,
        href,
        rank: rank(ATTENTION.disabled),
      });
      continue;
    }
    if (p.auth_mode !== "protected") continue;
    const noGroups = p.groups.length === 0;
    const noMethods = !p.mtls_enabled && !p.sso_enabled && !p.token_enabled;
    if (!noGroups && !noMethods) continue;
    items.push({
      key: `project-${p.id}-lockout`,
      icon: FolderLockIcon,
      title: p.name,
      detail: `Protected with ${
        noGroups && noMethods
          ? "no groups and no sign-in methods"
          : noGroups
            ? "no groups"
            : "no sign-in methods"
      } · ${p.domain}`,
      look: ATTENTION.lockout,
      href,
      rank: rank(ATTENTION.lockout),
    });
  }

  return items.sort(
    (a, b) => a.rank - b.rank || a.title.localeCompare(b.title),
  );
}

function NeedsAttention({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <CircleCheckIcon className="size-4 shrink-0 text-ok-icon" aria-hidden />
        All clear: no credentials or CA near expiry, no disabled projects or
        users, no locked-out projects.
      </p>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2">
          <ShieldAlertIcon className="size-4" aria-hidden />
          Needs attention
          <Tag>{num(items.length)}</Tag>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ItemList
          label="Needs attention"
          items={items.map((item) => ({
            key: item.key,
            icon: item.icon,
            title: item.title,
            detail: item.detail,
            value: <StatusBadge look={item.look} />,
            href: item.href,
          }))}
        />
      </CardContent>
    </Card>
  );
}

export function OverviewScreen({
  initial,
  initialUsers,
  initialProjects,
}: {
  initial: StatusResponse;
  initialUsers: AegisUser[];
  initialProjects: AegisProject[];
}) {
  const now = useNow();
  const [status, setStatus] = useState<StatusResponse>(initial);
  const [users, setUsers] = useState<AegisUser[]>(initialUsers);
  const [projects, setProjects] = useState<AegisProject[]>(initialProjects);
  const [prevInitial, setPrevInitial] = useState({
    status: initial,
    users: initialUsers,
    projects: initialProjects,
  });
  if (
    prevInitial.status !== initial ||
    prevInitial.users !== initialUsers ||
    prevInitial.projects !== initialProjects
  ) {
    setPrevInitial({
      status: initial,
      users: initialUsers,
      projects: initialProjects,
    });
    setStatus(initial);
    setUsers(initialUsers);
    setProjects(initialProjects);
  }
  const [rotateMode, setRotateMode] = useState<
    "grace" | "finish" | "immediate" | null
  >(null);

  const hasRetiringCA = status.ca_keys.some((k) => k.role === "retiring");

  async function reloadData() {
    const [fresh, u, p] = await Promise.all([
      aegisApi.status(),
      aegisApi.usersList(),
      aegisApi.projectsList(),
    ]);
    setStatus(fresh);
    setUsers(u.users);
    setProjects(p.managed);
  }

  async function refresh() {
    try {
      await reloadData();
    } catch (err) {
      toast.add({ type: "error", title: describeError(err) });
    }
  }

  async function confirmRotate() {
    if (!rotateMode) return;
    const mode = rotateMode;
    const res = await aegisApi.caRotate(mode);
    setStatus((prev) => ({ ...prev, ca_keys: res.ca_keys }));
    toast.add({
      type: "success",
      title:
        mode === "grace"
          ? "Started graceful CA rotation (dual-CA trust pool active)."
          : mode === "finish"
            ? "Finalized CA rotation and removed retiring CA."
            : "Completed immediate CA rotation; previous certs and sessions revoked.",
    });
    if (mode !== "immediate") {
      void reloadData().catch(() => {});
    }
  }

  return (
    <>
      <PageHeader
        title="Overview"
        meta={<Tag mono>v{status.version}</Tag>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
            <Button render={<Link href="/projects/new" />} nativeButton={false}>
              <PlusIcon aria-hidden />
              New project
            </Button>
          </div>
        }
      />

      <CardStack>
        <KpiCardGrid>
          <KpiCard
            label="Projects"
            value={status.counts.projects}
            caption={
              status.counts.external_sites > 0
                ? `${num(status.counts.protected_projects)} protected · ${num(status.counts.public_projects)} public · ${num(status.counts.external_sites)} external`
                : `${num(status.counts.protected_projects)} protected · ${num(status.counts.public_projects)} public`
            }
          />
          <KpiCard
            label="Users"
            value={status.counts.users}
            caption={`${num(status.counts.groups)} ${status.counts.groups === 1 ? "group" : "groups"}`}
          />
          <KpiCard
            label="Credentials"
            value={
              status.counts.active_certs +
              status.counts.active_tokens +
              status.counts.active_sso_users
            }
            caption={`${num(status.counts.active_certs)} mTLS · ${num(status.counts.active_tokens)} token · ${num(status.counts.active_sso_users)} SSO`}
          />
          <KpiCard
            label="SSO sessions"
            value={status.counts.active_sessions}
            caption={`${num(status.counts.active_sso_users)} SSO ${status.counts.active_sso_users === 1 ? "user" : "users"}`}
          />
        </KpiCardGrid>

        <Facts
          items={[
            {
              label: "Server domain",
              value: (
                <span className="font-mono text-xs" translate="no">
                  {status.domain || "—"}
                </span>
              ),
            },
            {
              label: "Caddy Admin API",
              value: (
                <StatusText
                  look={status.caddy_reachable ? HEALTH.ok : HEALTH.down}
                />
              ),
            },
            {
              label: "SSO portal",
              value: (
                <StatusText
                  look={status.sso.enabled ? HEALTH.enabled : HEALTH.disabled}
                />
              ),
              hint: status.sso.enabled ? (
                <span className="font-mono text-xs" translate="no">
                  {status.sso.host}
                </span>
              ) : (
                "HTTP Basic Auth fallback · Optional in Settings"
              ),
            },
            {
              label: "Panel domain",
              value: (
                <span className="font-mono text-xs" translate="no">
                  {status.panel_domain || "—"}
                </span>
              ),
            },
          ]}
        />
        <Card id="root-ca" className="scroll-mt-6">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle as="h2" className="flex items-center gap-2">
              <ShieldCheckIcon className="size-4" aria-hidden />
              Server Root CA
            </CardTitle>
            <CardDescription>
              Single-server Certificate Authority stored on this host (0600
              aegis:aegis). Stock Caddy verifies client certificates against the
              public bundle.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              render={<a href="/api/ca/cert" download="ca.pem" />}
              nativeButton={false}
            >
              <DownloadIcon aria-hidden />
              Download ca.pem
            </Button>
            {hasRetiringCA ? (
              <Button variant="outline" onClick={() => setRotateMode("finish")}>
                Finish rotation
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setRotateMode("grace")}>
                Start graceful rotate
              </Button>
            )}
            <Button
              variant="destructive"
              onClick={() => setRotateMode("immediate")}
            >
              <ShieldAlertIcon aria-hidden />
              Emergency rotate
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {status.ca_keys.map((k) => (
            <div
              key={k.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    look={k.role === "active" ? HEALTH.active : HEALTH.retiring}
                  />
                  <Tag mono>{k.serial.slice(0, 16)}</Tag>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-mono">{k.fingerprint}</span>
                  <CopyButton value={k.fingerprint} label="CA fingerprint" />
                </div>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <div>
                  Expires <Time iso={k.not_after} mode="day" />
                </div>
                <div>
                  Created <Time iso={k.created_at} mode="ago" />
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

        <NeedsAttention items={attentionItems(status, users, projects, now)} />
      </CardStack>

      <ConfirmDialog
        open={rotateMode !== null}
        onOpenChange={(open) => {
          if (!open) setRotateMode(null);
        }}
        destructive={rotateMode === "immediate" || rotateMode === "finish"}
        typeToConfirm={
          rotateMode === "immediate" ? status.domain || "rotate" : undefined
        }
        title={
          rotateMode === "grace"
            ? "Start graceful Root CA rotation?"
            : rotateMode === "finish"
              ? "Finalize Root CA rotation?"
              : "Emergency Root CA rotation"
        }
        description={
          rotateMode === "grace"
            ? "Generates a new active Root CA while keeping the previous CA in ca.pem during the grace window. Rotate user mTLS certificates, then click Finish rotation."
            : rotateMode === "finish"
              ? "Removes the retiring Root CA from ca.pem and invalidates any client certificates still signed by it."
              : "Immediately replaces the Root CA, revokes ALL active mTLS certificates and ALL active SSO sessions, and reloads Caddy. Use sudo aegis on the server to reissue your sudo mTLS cert."
        }
        action={
          rotateMode === "grace"
            ? "Start rotation"
            : rotateMode === "finish"
              ? "Finalize rotation"
              : "Rotate immediately"
        }
        onConfirm={confirmRotate}
      />
    </>
  );
}
