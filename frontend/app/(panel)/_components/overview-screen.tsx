"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CircleCheckIcon,
  DownloadIcon,
  FolderLockIcon,
  FolderXIcon,
  GlobeIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  UserXIcon,
  type LucideIcon,
} from "lucide-react";

import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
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
  versionLabel,
} from "@/lib/aegis-api";
import {
  isRotating,
  losersOnEmergency,
  losersOnFinish,
  nameLosers,
  type CertLosers,
} from "@/lib/ca-rotation";
import {
  CA_WARN_DAYS,
  daysLeft,
  expiryPhrase,
  expiryState,
  expiryTone,
  needsRenewal,
  shortLeft,
} from "@/lib/expiry";
import { day, num, plural } from "@/lib/format";
import type { OperatorContext } from "@/lib/lockout";
import { caddyWaitReason, plainReason, plainThrow } from "@/lib/plain-error";
import { toast } from "@/components/ui/toast";

const HEALTH = defineStatuses({
  ok: { tone: "ok", label: "Connected" },
  down: { tone: "danger", label: "Unreachable" },
  behind: { tone: "warn", label: "Behind" },
  off: { tone: "neutral", label: "Off" },
  waiting: { tone: "warn", label: "Waiting" },
  active: { tone: "ok", label: "Active" },
  retiring: { tone: "warn", label: "Retiring" },
});

const ATTENTION = defineStatuses({
  disabled: { tone: "neutral", label: "Disabled" },
  lockout: { tone: "danger", label: "Blocks everyone" },
  open: { tone: "danger", label: "Open to everyone" },
  unfinished: { tone: "warn", label: "Not finished" },
  waiting: { tone: "warn", label: "Waiting" },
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

  const panel = projects.find((p) => p.domain === status.panel_domain);
  if (status.panel_auth_mode === "public" && panel?.enabled) {
    items.push({
      key: "panel-public",
      icon: ShieldAlertIcon,
      title: "Anyone can manage Aegis",
      detail: `This panel needs no sign-in · ${status.panel_domain}`,
      look: ATTENTION.open,
      href: `/projects/${panel.id}`,
      rank: -1,
    });
  }

  if (status.caddy_sync?.state === "waiting") {
    items.push({
      key: "caddy-waiting",
      icon: GlobeIcon,
      title: "Caddy does not have the latest changes",
      detail: `${caddyWaitReason(status.caddy_sync.reason)}. Aegis keeps trying`,
      look: ATTENTION.waiting,
      href: "/audit",
      rank: 0,
    });
  }

  if (isRotating(status.ca_keys)) {
    const left = losersOnFinish(users, status.ca_keys, status.actor);
    items.push({
      key: "ca-rotation",
      icon: ShieldCheckIcon,
      title: "Root CA rotation is not finished",
      detail: left.names.length
        ? `Still on the old certificate: ${nameLosers(left)}`
        : "Everyone has a new certificate. You can finish it",
      look: ATTENTION.unfinished,
      href: left.names.length ? "/users?credential=old-ca" : "#root-ca",
      rank: rank(ATTENTION.unfinished),
    });
  }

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
  operator,
}: {
  initial: StatusResponse;
  initialUsers: AegisUser[];
  initialProjects: AegisProject[];
  /** The signed-in operator: finishing a rotation can cost them the panel. */
  operator: OperatorContext | null;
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

  const losers: CertLosers =
    rotateMode === "finish"
      ? losersOnFinish(users, status.ca_keys, operator?.username)
      : rotateMode === "immediate"
        ? losersOnEmergency(users, operator?.username)
        : { names: [], self: false };

  const hasRetiringCA = isRotating(status.ca_keys);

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
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  /** The dialog names people, so it opens on what is true now. */
  async function askRotate(mode: "finish" | "immediate") {
    try {
      await reloadData();
      setRotateMode(mode);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  async function confirmRotate() {
    if (!rotateMode) return;
    const mode = rotateMode;
    try {
      const res = await aegisApi.caRotate(mode);
      setStatus((prev) => ({ ...prev, ca_keys: res.ca_keys }));
    } catch (err) {
      // It may be refused because someone else rotated: show that behind it.
      void reloadData().catch(() => {});
      throw plainThrow(err);
    }
    toast.add({
      type: "success",
      title:
        mode === "grace"
          ? "Rotation started. Give everyone a new certificate, then finish it"
          : mode === "finish"
            ? "Rotation finished. The old Root CA is gone"
            : "Root CA replaced. Old certificates and sessions no longer work",
    });
    if (mode !== "immediate") {
      void reloadData().catch(() => {});
    }
  }

  return (
    <>
      <PageHeader
        title="Overview"
        meta={<Tag mono>{versionLabel(status.version)}</Tag>}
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
              label: "Caddy",
              value: (
                <StatusText
                  look={
                    !status.caddy_reachable
                      ? HEALTH.down
                      : status.caddy_sync?.state === "waiting"
                        ? HEALTH.behind
                        : HEALTH.ok
                  }
                />
              ),
            },
            {
              label: "SSO portal",
              value: <StatusText look={HEALTH[status.sso.state]} />,
              hint:
                status.sso.state === "off" ? (
                  "Browser's password prompt"
                ) : (
                  <span className="font-mono text-xs" translate="no">
                    {status.sso.host}
                  </span>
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
                Signs every client certificate. It is stored only on this
                server; Caddy checks certificates against its public part,
                ca.pem.
              </CardDescription>
            </div>
            <div className="flex max-w-full flex-wrap items-center gap-2">
              <Button
                variant="outline"
                render={<a href="/api/ca/cert" download="ca.pem" />}
                nativeButton={false}
              >
                <DownloadIcon aria-hidden />
                Download ca.pem
              </Button>
              {hasRetiringCA ? (
                <ActionButton
                  variant="outline"
                  onAction={() => askRotate("finish")}
                >
                  Finish rotation
                </ActionButton>
              ) : (
                <Button
                  variant="outline"
                  onClick={() => setRotateMode("grace")}
                >
                  Start rotation
                </Button>
              )}
              <ActionButton
                variant="destructive"
                icon={<ShieldAlertIcon aria-hidden />}
                onAction={() => askRotate("immediate")}
              >
                Emergency rotation
              </ActionButton>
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
                      look={
                        k.role === "active" ? HEALTH.active : HEALTH.retiring
                      }
                    />
                    <Tag mono>{k.serial.slice(0, 16)}</Tag>
                  </div>
                  <div className="flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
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
          rotateMode === "immediate" || losers.names.length > 0
            ? status.domain || "rotate"
            : undefined
        }
        title={
          rotateMode === "grace"
            ? "Start Root CA rotation?"
            : rotateMode === "finish"
              ? "Finish Root CA rotation?"
              : "Emergency Root CA rotation"
        }
        description={
          rotateMode === "grace" ? (
            "A new Root CA signs certificates from now on. The old one keeps working until you finish the rotation, so there is time to give everyone a new certificate."
          ) : (
            <LockoutNote
              reasons={
                losers.self && operator?.method === "mtls"
                  ? [
                      rotateMode === "finish"
                        ? "You signed in with a certificate of the old Root CA. Rotate your own certificate first."
                        : "You signed in with a certificate, and it stops working too.",
                    ]
                  : rotateMode === "immediate" && operator?.method === "sso"
                    ? ["Your own session ends with the others."]
                    : []
              }
              title={
                rotateMode === "immediate" && operator?.method === "sso"
                  ? "This signs you out"
                  : undefined
              }
              undo={operator?.method === "mtls"}
            >
              {rotateMode === "finish"
                ? "The old Root CA is removed for good. "
                : "The Root CA is replaced at once, and everyone signed in through the SSO portal is signed out. "}
              {losers.names.length > 0
                ? `${plural(losers.names.length, "certificate")} ${losers.names.length === 1 ? "stops" : "stop"} working: ${nameLosers(losers)}.`
                : "Nobody loses a certificate."}
            </LockoutNote>
          )
        }
        action={
          rotateMode === "grace"
            ? "Start rotation"
            : rotateMode === "finish"
              ? "Finish rotation"
              : "Replace the Root CA"
        }
        onConfirm={confirmRotate}
      />
    </>
  );
}
