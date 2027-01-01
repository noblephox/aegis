"use client";

import { useRef, useState } from "react";
import {
  AtSignIcon,
  CircleCheckIcon,
  FolderLockIcon,
  FolderXIcon,
  GlobeIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  ServerOffIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";

import {
  ADDRESS_STATUS,
  DOMAIN_STATUS,
} from "@/app/(panel)/_components/domain-status";
import { ActionButton } from "@/components/kit/action-button";
import { SERVER_STATUS } from "@/app/(panel)/_components/server-status";
import { useNow } from "@/components/kit/ashy-context";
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
import { ItemList } from "@/components/widgets/item-list";
import { KpiCard, KpiCardGrid } from "@/components/widgets/kpi-card";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import {
  aegisApi,
  type AegisProject,
  type AegisServer,
  type DomainsResponse,
  type AegisUser,
  type StatusResponse,
  versionLabel,
} from "@/lib/aegis-api";
import { isRotating, losersOnFinish, nameLosers } from "@/lib/ca-rotation";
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
import { usePoll } from "@/hooks/use-poll";
import {
  certificateFails,
  domainHref,
  domainState,
  leadsAway,
  ownerOf,
} from "@/lib/names";
import { opensForGroups } from "@/lib/path-rules";
import { caddyWaitReason, plainReason } from "@/lib/plain-error";
import { whyClosed } from "@/lib/project-state";
import { toast } from "@/components/ui/toast";

const HEALTH = defineStatuses({
  ok: { tone: "ok", label: "Connected" },
  down: { tone: "danger", label: "Unreachable" },
  behind: { tone: "warn", label: "Behind" },
  off: { tone: "neutral", label: "Off" },
  waiting: { tone: "warn", label: "Waiting" },
  active: { tone: "ok", label: "Active" },
  silent: { tone: "danger", label: "Not answering" },
  retiring: { tone: "warn", label: "Retiring" },
});

const ATTENTION = defineStatuses({
  lockout: { tone: "danger", label: "Blocks everyone" },
  open: { tone: "danger", label: "Open to everyone" },
  unfinished: { tone: "warn", label: "Not finished" },
  waiting: { tone: "warn", label: "Waiting" },
  unserved: { tone: "neutral", label: "Not served" },
  offline: { tone: "danger", label: "Offline" },
  silent: { tone: "danger", label: "Not answering" },
  unknown: { tone: "warn", label: "Not known" },
  dns: { tone: "danger", label: "DNS" },
});

type Outside = {
  servers: AegisServer[];
  names: DomainsResponse | null;
  /** What could not be looked up. */
  unknown: string[];
};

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

/** With these Aegis can no longer change the DNS records. */
const BAD_TOKEN = new Set(["refused", "readonly", "pending"]);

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
  outside: Outside,
  now: string | null,
): AttentionItem[] {
  const items: AttentionItem[] = [];
  const rank = (look: StatusLook, days: number | null = null) =>
    TONE_RANK[look.tone] * 100_000 + (days ?? 50_000);

  const panel = projects.find((p) => p.id === status.panel_project_id);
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

  const projectHref = (name: string) => {
    const p = projects.find((x) => x.name === name);
    return p ? `/projects/${p.id}` : "/projects";
  };
  for (const s of outside.servers) {
    const on = s.projects.map((p) => p.name).join(", ");
    if (s.state === "offline" && on)
      items.push({
        key: `server-${s.name}`,
        icon: ServerOffIcon,
        title: s.name,
        detail: `Server is not connected: ${on} can't be reached`,
        look: ATTENTION.offline,
        href: "/servers",
        rank: rank(ATTENTION.offline),
      });
    else if (s.state !== "connected" && on)
      items.push({
        key: `server-${s.name}`,
        icon: ServerOffIcon,
        title: s.name,
        detail:
          s.state === "expired"
            ? `Its command was not used within an hour: ${on} can't be reached`
            : `Server has not connected yet: ${on} can't be reached`,
        look: SERVER_STATUS[s.state === "expired" ? "expired" : "waiting"],
        href: "/servers",
        rank: rank(ATTENTION.waiting),
      });
    else
      for (const p of s.projects.filter((x) => x.error))
        items.push({
          key: `app-${p.name}`,
          icon: ServerOffIcon,
          title: p.name,
          detail: `The app on ${s.name} does not answer`,
          look: ATTENTION.silent,
          href: projectHref(p.name),
          rank: rank(ATTENTION.silent),
        });
  }
  const dns = outside.names;
  for (const d of dns?.domains ?? []) {
    const away = d.hosts.filter(leadsAway);
    // One row per domain: what is wrong with it is one thing to do.
    if (d.cloudflare && BAD_TOKEN.has(d.cloudflare.state)) {
      const look = DOMAIN_STATUS[domainState(d)];
      items.push({
        key: `token-${d.name}`,
        icon: AtSignIcon,
        title: d.name,
        detail: d.cloudflare.detail ?? "Its Cloudflare token does not work",
        look,
        href: domainHref(d.name),
        rank: rank(look),
      });
    } else if (away.length > 0)
      items.push({
        key: `names-${d.name}`,
        icon: AtSignIcon,
        title: away.length === 1 ? ownerOf(away[0]) : d.name,
        detail:
          away.length === 1
            ? `${away[0].host} does not lead to this server`
            : `${away.length} names do not lead to this server`,
        look: ATTENTION.dns,
        href: domainHref(d.name),
        rank: rank(ATTENTION.dns),
      });
    if (certificateFails(d))
      items.push({
        key: `certificate-${d.name}`,
        icon: ShieldAlertIcon,
        title: d.name,
        detail: d.certificate?.detail || "Its certificate could not be renewed",
        look: DOMAIN_STATUS.certificate,
        href: domainHref(d.name),
        rank: rank(DOMAIN_STATUS.certificate),
      });
  }
  for (const [family, label] of [
    ["ipv4", "IPv4"],
    ["ipv6", "IPv6"],
  ] as const) {
    const one = dns?.addresses?.[family];
    if (!one || one.mode === "off" || one.check.state !== "other") continue;
    items.push({
      key: `address-${family}`,
      icon: AtSignIcon,
      title: `${label} address`,
      detail: `${one.mode === "set" ? one.address : one.found} does not lead to this server`,
      look: ADDRESS_STATUS.other,
      href: "/settings",
      rank: rank(ADDRESS_STATUS.other),
    });
  }
  for (const h of dns?.other_hosts.filter(leadsAway) ?? [])
    items.push({
      key: `name-${h.host}`,
      icon: AtSignIcon,
      title: ownerOf(h),
      detail: `${h.host} does not lead to this server`,
      look: ATTENTION.dns,
      href: "/domains",
      rank: rank(ATTENTION.dns),
    });
  for (const what of outside.unknown)
    items.push({
      key: `unknown-${what}`,
      icon: ServerOffIcon,
      title: what,
      detail: "Could not be checked. Refresh to try again",
      look: ATTENTION.unknown,
      href: what === "DNS" ? "/domains" : "/servers",
      rank: rank(ATTENTION.unknown),
    });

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

  if (status.sso.state === "active" && status.sso.reason)
    items.push({
      key: "portal-silent",
      icon: ServerOffIcon,
      title: "SSO portal",
      detail: "Nothing answers there, so nobody can sign in with SSO",
      look: ATTENTION.silent,
      href: "/settings",
      rank: rank(ATTENTION.silent),
    });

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
      href: left.names.length
        ? "/users?credential=old-ca"
        : "/settings#root-ca",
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
      href: "/settings#root-ca",
      rank: rank(look, daysLeft(k.not_after, now)),
    });
  }

  for (const u of users) {
    const href = `/users/${encodeURIComponent(u.username)}`;
    // Expiring credentials of a disabled user let nobody in either way.
    if (!u.enabled) continue;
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
    if (!p.enabled) continue;
    if (p.domains.length === 0) {
      items.push({
        key: `project-${p.id}-domains`,
        icon: FolderXIcon,
        title: p.name,
        detail: "No domains: Caddy does not serve it",
        look: ATTENTION.unserved,
        href,
        rank: rank(ATTENTION.unserved),
      });
    }
    if (whyClosed(p) === null) continue;
    const noGroups = !opensForGroups(p);
    const noMethods = !p.mtls_enabled && !p.sso_enabled && !p.token_enabled;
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
      }`,
      look: ATTENTION.lockout,
      href,
      rank: rank(ATTENTION.lockout),
    });
  }

  return items.sort(
    (a, b) => a.rank - b.rank || a.title.localeCompare(b.title),
  );
}

function NeedsAttention({
  items,
  looking,
}: {
  items: AttentionItem[];
  /** The servers or the DNS have not answered yet. */
  looking: boolean;
}) {
  if (items.length === 0 && looking)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Checking servers and DNS...
      </p>
    );
  if (items.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <CircleCheckIcon className="size-4 shrink-0 text-ok-icon" aria-hidden />
        All clear.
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
        {looking ? (
          <CardDescription role="status">
            Checking servers and DNS...
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent>
        <ItemList
          label="Needs attention"
          items={items.map((item) => ({
            key: item.key,
            icon: item.icon,
            title: item.title,
            detail: item.detail,
            badge: <StatusBadge look={item.look} />,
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
  // Looked up after the page is there: the DNS can take seconds.
  const servers = usePoll(() => aegisApi.serversList(), { every: 30_000 });
  const anew = useRef(false);
  const names = usePoll(
    () => {
      const check = anew.current;
      anew.current = false;
      return aegisApi.domainsList(check);
    },
    { every: 60_000 },
  );
  const outside: Outside = {
    servers: servers.data?.servers ?? [],
    names: names.data ?? null,
    unknown: [
      ...(servers.error && !servers.data ? ["Servers"] : []),
      ...(names.error && !names.data ? ["DNS"] : []),
    ],
  };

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
    anew.current = true;
    names.reload();
    servers.reload();
    try {
      await reloadData();
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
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
              value: (
                <StatusText
                  look={
                    status.sso.state === "active" && status.sso.reason
                      ? HEALTH.silent
                      : HEALTH[status.sso.state]
                  }
                />
              ),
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

        {/* Last: its rows come when servers and DNS have answered. */}
        <NeedsAttention
          items={attentionItems(status, users, projects, outside, now)}
          looking={
            (!servers.data && !servers.error) || (!names.data && !names.error)
          }
        />
      </CardStack>
    </>
  );
}
