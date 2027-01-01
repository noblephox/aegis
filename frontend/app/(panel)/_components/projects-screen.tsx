"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ExternalLinkIcon,
  GlobeIcon,
  LayersIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  SignalIcon,
} from "lucide-react";

import { PROJECT_STATUS } from "@/app/(panel)/_components/project-status";
import { ActionButton } from "@/components/kit/action-button";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { MultiSelect } from "@/components/kit/multi-select";
import { OverflowList } from "@/components/kit/overflow-list";
import { PageHeader } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { SearchInput } from "@/components/kit/search-input";
import { EmptyState, NoMatches } from "@/components/kit/states";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
import { useSearchState } from "@/hooks/use-search-state";
import {
  aegisApi,
  type AegisProject,
  type DomainsResponse,
  type ExternalSite,
} from "@/lib/aegis-api";
import { groupsOf } from "@/lib/path-rules";
import { plainReason } from "@/lib/plain-error";
import { picksOf } from "@/lib/facets";
import { knownPicks } from "@/lib/picks";
import { projectState, type ProjectState } from "@/lib/project-state";

const DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function domainHref(domain: string): string | undefined {
  const trimmed = domain.trim();
  if (!DOMAIN_RE.test(trimmed)) return undefined;
  try {
    const url = new URL(`https://${trimmed}`);
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== trimmed.toLowerCase()
    ) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

const STATUS = defineStatuses({
  external: { tone: "info", label: "Caddyfile" },
});

const AUTH_OPTIONS = [
  { value: "mtls", label: "mTLS" },
  { value: "sso", label: "SSO" },
  { value: "token", label: "Token" },
  { value: "public", label: "Public" },
];

const STATUS_OPTIONS = [
  { value: "enabled", label: "Enabled" },
  { value: "closed", label: "Nobody gets in" },
  { value: "lost", label: "No DNS" },
  { value: "unserved", label: "No domains" },
  { value: "disabled", label: "Disabled" },
  { value: "external", label: "External (Caddyfile)" },
];

/** The filters as the address holds them: Back brings them all back. */
const NO_FILTERS = { q: "", auth: "", group: "", status: "" };

type ProjectRow = {
  id: string;
  kind: "managed" | "external";
  name: string;
  domains: string[];
  upstream: string;
  project?: AegisProject;
  state?: ProjectState;
};

/** On a phone: who gets in, how, and where, in plain words. */
function ProjectPhoneRow({ row }: { row: ProjectRow }) {
  const p = row.project;
  if (!p) {
    return (
      <PhoneRow
        mono
        name={row.name}
        badge={<StatusBadge look={STATUS.external} />}
        facts={["Unmanaged", ...(row.upstream ? [row.upstream] : [])]}
      />
    );
  }
  const methods = [
    ...(p.mtls_enabled ? ["mTLS"] : []),
    ...(p.sso_enabled ? ["SSO"] : []),
    ...(p.token_enabled ? ["Token"] : []),
  ].join(", ");
  const groups = groupsOf(p).join(", ");
  return (
    <PhoneRow
      name={p.name}
      badge={<StatusBadge look={PROJECT_STATUS[row.state ?? "enabled"]} />}
      facts={[
        p.domains.length > 1
          ? `${p.domains[0]} +${p.domains.length - 1}`
          : (p.domains[0] ?? "No domains"),
        ...(p.auth_mode === "public"
          ? ["Public"]
          : [
              ...(p.rest_access === "anyone" ? ["Partly public"] : []),
              !groups
                ? "No groups"
                : p.groups_match === "all" && p.groups.length > 1
                  ? `All of ${groups}`
                  : groups,
              methods || "No sign-in method",
            ]),
      ]}
    />
  );
}

export function ProjectsScreen({
  initialManaged,
  initialExternal,
  initialNames,
}: {
  initialManaged: AegisProject[];
  initialExternal: ExternalSite[];
  initialNames: DomainsResponse | null;
}) {
  const [managed, setManaged] = useState(initialManaged);
  const [external, setExternal] = useState(initialExternal);
  const names =
    usePoll(() => aegisApi.domainsList(), { every: 60_000 }).data ??
    initialNames;
  const [prevInitial, setPrevInitial] = useState({
    managed: initialManaged,
    external: initialExternal,
  });
  if (
    prevInitial.managed !== initialManaged ||
    prevInitial.external !== initialExternal
  ) {
    setPrevInitial({ managed: initialManaged, external: initialExternal });
    setManaged(initialManaged);
    setExternal(initialExternal);
  }
  const [params, setParams, resetFilters] = useSearchState(NO_FILTERS);
  const query = params.q;
  const authFilters = useMemo(
    () => knownPicks(params.auth, AUTH_OPTIONS),
    [params.auth],
  );
  const groupFilters = useMemo(() => picksOf(params.group), [params.group]);
  const statusFilters = useMemo(
    () => knownPicks(params.status, STATUS_OPTIONS),
    [params.status],
  );

  async function refresh() {
    try {
      const data = await aegisApi.projectsList();
      setManaged(data.managed);
      setExternal(data.external);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const groupOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of managed) {
      for (const g of groupsOf(p)) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, count]) => ({ value, label: value, count }));
  }, [managed]);

  const allRows = useMemo<ProjectRow[]>(
    () => [
      ...managed.map((p) => ({
        id: `m-${p.id}`,
        kind: "managed" as const,
        name: p.name,
        domains: p.domains,
        upstream: p.server ? `${p.upstream} on ${p.server}` : p.upstream,
        project: p,
        state: projectState(p, names),
      })),
      ...external.map((e) => ({
        id: `e-${e.domain}`,
        kind: "external" as const,
        name: e.domain,
        domains: [e.domain],
        upstream: e.upstreams.join(", "),
      })),
    ],
    [managed, external, names],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((r) => {
      const p = r.project;
      if (
        statusFilters.length > 0 &&
        !statusFilters.some((s) =>
          s === "external" ? r.kind === "external" : r.state === s,
        )
      )
        return false;
      if (authFilters.length > 0) {
        if (!p) return false;
        const matchesAuth = authFilters.some((m) => {
          if (m === "public") return p.auth_mode === "public";
          if (m === "mtls") return p.mtls_enabled;
          if (m === "sso") return p.sso_enabled;
          if (m === "token") return p.token_enabled;
          return false;
        });
        if (!matchesAuth) return false;
      }
      if (groupFilters.length > 0) {
        if (!p || !groupFilters.some((g) => groupsOf(p).includes(g)))
          return false;
      }
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.domains.some((d) => d.toLowerCase().includes(q)) ||
        r.upstream.toLowerCase().includes(q) ||
        (p ? groupsOf(p).some((g) => g.toLowerCase().includes(q)) : false)
      );
    });
  }, [allRows, query, authFilters, groupFilters, statusFilters]);

  const activeFilters =
    (query.trim() ? 1 : 0) +
    (authFilters.length > 0 ? 1 : 0) +
    (groupFilters.length > 0 ? 1 : 0) +
    (statusFilters.length > 0 ? 1 : 0);

  const filterBar = (
    <FilterBar
      active={activeFilters}
      onClear={resetFilters}
      search={
        <SearchInput
          id="projects-search"
          aria-label="Search projects"
          value={query}
          onChange={(q) => setParams({ q })}
          placeholder="Search projects"
        />
      }
    >
      <FilterField
        id="projects-auth"
        label="Auth"
        active={authFilters.length > 0}
        onClear={() => setParams({ auth: "" })}
      >
        <MultiSelect
          id="projects-auth"
          labelledBy="projects-auth-label"
          icon={<LockIcon aria-hidden />}
          noun="methods"
          value={authFilters}
          onChange={(next) => setParams({ auth: next.join(",") })}
          options={AUTH_OPTIONS}
        />
      </FilterField>
      <FilterField
        id="projects-group"
        label="Group"
        active={groupFilters.length > 0}
        onClear={() => setParams({ group: "" })}
      >
        <MultiSelect
          id="projects-group"
          labelledBy="projects-group-label"
          icon={<LayersIcon aria-hidden />}
          noun="groups"
          value={groupFilters}
          onChange={(next) => setParams({ group: next.join(",") })}
          options={groupOptions}
        />
      </FilterField>
      <FilterField
        id="projects-status"
        label="Status"
        active={statusFilters.length > 0}
        onClear={() => setParams({ status: "" })}
      >
        <MultiSelect
          id="projects-status"
          labelledBy="projects-status-label"
          icon={<SignalIcon aria-hidden />}
          noun="statuses"
          value={statusFilters}
          onChange={(next) => setParams({ status: next.join(",") })}
          options={STATUS_OPTIONS}
        />
      </FilterField>
    </FilterBar>
  );

  const columns: Columns<ProjectRow> = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Project",
        meta: { hideable: false, minWidth: 110, grow: 1 },
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === "managed" && item.project) {
            return <span className="font-medium">{item.name}</span>;
          }
          return (
            <span className="font-mono text-muted-foreground">{item.name}</span>
          );
        },
      },
      {
        id: "domains",
        header: "Domains",
        meta: { minWidth: 220, grow: 3, priority: 2 },
        cell: ({ row }) => {
          const { domains } = row.original;
          if (domains.length === 0) return <Tag variant="dashed">None</Tag>;
          const [first] = domains;
          return (
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
              <span className="truncate">{first}</span>
              {domains.length > 1 ? (
                <span
                  className="shrink-0 text-muted-foreground"
                  title={domains.slice(1).join("\n")}
                >
                  +{domains.length - 1}
                </span>
              ) : null}
              {domainHref(first) ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={`Open ${first}`}
                  render={
                    <a
                      href={domainHref(first)}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                  nativeButton={false}
                >
                  <ExternalLinkIcon aria-hidden />
                </Button>
              ) : null}
            </div>
          );
        },
      },
      {
        accessorKey: "upstream",
        header: "Upstream",
        meta: { width: "fit", priority: 4 },
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            {row.original.upstream || "—"}
          </span>
        ),
      },
      {
        id: "auth",
        meta: { width: "fit" },
        header: "Access policy",
        cell: ({ row }) => {
          const p = row.original.project;
          if (!p) return <Tag variant="dashed">Unmanaged</Tag>;
          if (p.auth_mode === "public") return <Tag>Public</Tag>;
          return (
            <div className="flex flex-wrap items-center gap-1">
              {p.mtls_enabled ? <Tag>mTLS</Tag> : null}
              {p.sso_enabled ? <Tag>SSO</Tag> : null}
              {p.token_enabled ? <Tag>Token</Tag> : null}
              {p.rest_access === "anyone" ? <Tag>Partly public</Tag> : null}
            </div>
          );
        },
      },
      {
        id: "groups",
        meta: { minWidth: 170, grow: 2 },
        header: "Allowed groups",
        cell: ({ row }) => {
          const p = row.original.project;
          if (!p || p.auth_mode === "public") {
            return <span className="text-muted-foreground">—</span>;
          }
          const groups = groupsOf(p);
          if (groups.length === 0) {
            return <Tag variant="dashed">None</Tag>;
          }
          return (
            <OverflowList lines={1} noun="groups" texts={groups}>
              {groups.map((g) => (
                <Tag key={g} mono>
                  {g}
                </Tag>
              ))}
            </OverflowList>
          );
        },
      },
      {
        id: "status",
        header: "Status",
        meta: { width: "fit" },
        cell: ({ row }) => {
          const { state } = row.original;
          return (
            <StatusBadge
              look={state ? PROJECT_STATUS[state] : STATUS.external}
            />
          );
        },
      },
    ],
    [],
  );

  return (
    <>
      <PageHeader
        title="Projects"
        actions={
          <div className="flex items-center gap-2">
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

      <DataTable
        urlState
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        filterKey={JSON.stringify([
          query,
          authFilters,
          groupFilters,
          statusFilters,
        ])}
        rowHref={(r) => (r.project ? `/projects/${r.project.id}` : "")}
        rowLabel={(r) => `Open ${r.name}`}
        mobileRow={(r) => <ProjectPhoneRow row={r} />}
        filters={filterBar}
        steady={false}
        showPageSize={rows.length > 20}
        empty={
          activeFilters > 0 ? (
            <NoMatches what="projects" />
          ) : (
            <EmptyState
              icon={GlobeIcon}
              title="No projects registered"
              description="Add a site to decide who may reach it."
            />
          )
        }
      />
    </>
  );
}
