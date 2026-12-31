"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AtSignIcon, GlobeIcon, PlusIcon, RefreshCwIcon } from "lucide-react";

import { AddressesCard } from "@/app/(panel)/_components/addresses-card";
import {
  DomainDialog,
  type Editing,
} from "@/app/(panel)/_components/domain-dialog";
import {
  DOMAIN_STATUS,
  NAME_STATUS,
} from "@/app/(panel)/_components/domain-status";
import { useOpenNew } from "@/app/(panel)/_components/use-open-new";
import { ActionButton } from "@/components/kit/action-button";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { NameLine } from "@/components/kit/name-line";
import { OverflowList } from "@/components/kit/overflow-list";
import { PageHeader, Section } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { EmptyState } from "@/components/kit/states";
import { StatusBadge, statusOf } from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
import {
  aegisApi,
  type AegisDomain,
  type DomainsResponse,
  type UsedName,
} from "@/lib/aegis-api";
import { plural } from "@/lib/format";
import { domainHref, domainState, projectsOf } from "@/lib/names";
import { plainReason } from "@/lib/plain-error";

/** For a phone, in words: the portal is no project. */
function usedBy(d: AegisDomain) {
  const projects = new Set(d.hosts.map((h) => h.project).filter(Boolean)).size;
  const portal = d.hosts.some((h) => !h.project);
  if (projects === 0) return portal ? "SSO portal" : "No projects";
  return plural(projects, "project") + (portal ? " and SSO portal" : "");
}

const dnsOf = (d: AegisDomain) =>
  d.dns === "cloudflare" && d.auto_dns !== false ? "Cloudflare" : "By hand";

export function DomainsScreen({
  initial,
  projectIds,
}: {
  initial: DomainsResponse;
  /** To link a name to its project. */
  projectIds: Record<string, number>;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState<Editing | null>(null);
  // What this page itself last got; a poll that was sent later replaces it.
  const [own, setOwn] = useState({ data: initial, at: 0 });
  const poll = usePoll(() => aegisApi.domainsList(), {
    every: 30_000,
    delayFirst: true,
  });
  if (poll.data && poll.requestedAt && poll.requestedAt > own.at)
    setOwn({ data: poll.data, at: poll.requestedAt });
  const { data } = own;
  async function refresh() {
    const at = Date.now();
    try {
      setOwn({ data: await aegisApi.domainsList(true), at });
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  // A dialog with typed text goes one step back in the history as it closes,
  // which would undo opening the new domain: it is opened after that.
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    if (!opening) return;
    let timer = setTimeout(go, 300);
    function go() {
      window.removeEventListener("popstate", landed);
      router.push(domainHref(opening!));
    }
    function landed() {
      clearTimeout(timer);
      timer = setTimeout(go, 0);
    }
    window.addEventListener("popstate", landed);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("popstate", landed);
    };
  }, [opening, router]);

  useOpenNew(() => setAdding({ domain: null }));

  const columns: Columns<AegisDomain> = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Domain",
        meta: { hideable: false, minWidth: 220, grow: 2 },
        cell: ({ row }) => (
          <NameLine
            trailing={row.original.primary ? <Tag>Primary</Tag> : undefined}
          >
            {row.original.name}
          </NameLine>
        ),
      },
      {
        id: "dns",
        accessorFn: dnsOf,
        header: "DNS records",
        meta: { width: "fit", priority: 2 },
      },
      {
        id: "projects",
        accessorFn: (d) => projectsOf(d).length,
        header: "Projects",
        meta: { minWidth: 200, grow: 3, priority: 2 },
        cell: ({ row }) => {
          const projects = projectsOf(row.original);
          return projects.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <OverflowList lines={1} noun="projects" texts={projects}>
              {projects.map((p) => (
                <Tag key={p}>{p}</Tag>
              ))}
            </OverflowList>
          );
        },
      },
      {
        id: "status",
        accessorFn: (d) => DOMAIN_STATUS[domainState(d)].label,
        header: "Status",
        meta: { width: "fit" },
        cell: ({ row }) => (
          <StatusBadge look={DOMAIN_STATUS[domainState(row.original)]} />
        ),
      },
    ],
    [],
  );

  return (
    <>
      <PageHeader
        title="Domains"
        actions={
          <div className="flex items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
            <Button onClick={() => setAdding({ domain: null })}>
              <PlusIcon aria-hidden />
              Add domain
            </Button>
          </div>
        }
      />

      {data.addresses ? (
        <AddressesCard
          addresses={data.addresses}
          onSaved={(addresses) => {
            setOwn({ data: { ...data, addresses }, at: Date.now() });
            // The names may lead here now, or no longer.
            const at = Date.now();
            void aegisApi
              .domainsList()
              .then((fresh) => setOwn({ data: fresh, at }))
              .catch(() => {});
          }}
        />
      ) : null}

      <DataTable
        urlState
        label="Domains"
        data={data.domains}
        columns={columns}
        getRowId={(d) => d.name}
        rowHref={(d) => domainHref(d.name)}
        rowLabel={(d) => `Open ${d.name}`}
        mobileRow={(d) => (
          <PhoneRow
            name={d.name}
            badge={<StatusBadge look={DOMAIN_STATUS[domainState(d)]} />}
            facts={[dnsOf(d), usedBy(d), ...(d.primary ? ["Primary"] : [])]}
          />
        )}
        sortOptions={[]}
        showTotal={false}
        showPageSize={data.domains.length > 20}
        empty={
          <EmptyState
            icon={AtSignIcon}
            title="No domains"
            description="Add one, and projects can have names under it."
          />
        }
      />

      {data.other_hosts.length > 0 ? (
        <Section
          id="other-names"
          title="Names under none of these domains"
          description="Projects have them from before. Add their domain, or take them off the project."
        >
          <NamesTable
            label="Names under none of these domains"
            hosts={data.other_hosts}
            projectIds={projectIds}
          />
        </Section>
      ) : null}

      <DomainDialog
        editing={adding}
        known={data.domains.map((d) => d.name)}
        ips={data.server_ips}
        onClose={() => setAdding(null)}
        onSaved={(list, name) => {
          setOwn({ data: list, at: Date.now() });
          setOpening(name);
        }}
      />
    </>
  );
}

/** Names that projects use: each row opens its project. */
export function NamesTable({
  label,
  hosts,
  projectIds,
}: {
  label: string;
  hosts: UsedName[];
  projectIds: Record<string, number>;
}) {
  const columns: Columns<UsedName> = useMemo(
    () => [
      {
        accessorKey: "host",
        header: "Name",
        meta: { hideable: false, minWidth: 220, grow: 2 },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs">
            {row.original.host}
          </span>
        ),
      },
      {
        id: "project",
        accessorFn: (h) => h.project || "SSO portal",
        header: "Project",
        meta: { minWidth: 160, grow: 2, priority: 2 },
        cell: ({ row }) => (
          <span className="truncate font-medium">
            {row.original.project || "SSO portal"}
          </span>
        ),
      },
      {
        id: "state",
        accessorFn: (h) => statusOf(NAME_STATUS, h.state).label,
        header: "Status",
        meta: { width: "fit" },
        cell: ({ row }) => (
          <StatusBadge look={statusOf(NAME_STATUS, row.original.state)} />
        ),
      },
    ],
    [],
  );
  return (
    <DataTable
      urlState="names"
      label={label}
      data={hosts}
      columns={columns}
      getRowId={(h) => h.host}
      rowHref={(h) =>
        !h.project
          ? "/settings"
          : projectIds[h.project]
            ? `/projects/${projectIds[h.project]}`
            : ""
      }
      rowLabel={(h) => `Open ${h.project || "SSO portal"}`}
      mobileRow={(h) => (
        <PhoneRow
          mono
          name={h.host}
          badge={<StatusBadge look={statusOf(NAME_STATUS, h.state)} />}
          facts={[h.project || "SSO portal"]}
        />
      )}
      pageSize={10}
      showPageSize={false}
      sortOptions={[]}
      showTotal={false}
      empty={
        <EmptyState
          icon={GlobeIcon}
          title="No project uses it yet"
          description="Choose a name under it in a project."
        />
      }
    />
  );
}
