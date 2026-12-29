"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CloudIcon,
  ListIcon,
  RefreshCwIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";

import {
  DomainDialog,
  type Editing,
} from "@/app/(panel)/_components/domain-dialog";
import { TOKEN_STATUS } from "@/app/(panel)/_components/domain-status";
import { NamesTable } from "@/app/(panel)/_components/domains-screen";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { SetCrumb } from "@/components/kit/crumbs";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { PageHeader, Section } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { SearchInput } from "@/components/kit/search-input";
import { SelectField } from "@/components/kit/select-field";
import { EmptyState, NoMatches } from "@/components/kit/states";
import { StatusBadge } from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
import { useSearchState } from "@/hooks/use-search-state";
import { aegisApi, type DnsRecord, type DomainDetail } from "@/lib/aegis-api";
import { plural } from "@/lib/format";
import { leadsAway, nameAdvice, projectsOf } from "@/lib/names";
import { plainReason, plainThrow } from "@/lib/plain-error";

const recordType = (ip: string) => (ip.includes(":") ? "AAAA" : "A");

export function DomainDetailScreen({
  initial,
  projectIds,
}: {
  initial: DomainDetail;
  /** To link a name to its project. */
  projectIds: Record<string, number>;
}) {
  const router = useRouter();
  const { name } = initial.domain;
  // What this page itself last got; a poll that was sent later replaces it.
  const [own, setOwn] = useState({ data: initial, at: 0 });
  const settling = own.data.domain.hosts.some((h) => h.state === "new");
  const poll = usePoll(() => aegisApi.domainGet(name), {
    every: settling ? 4_000 : 30_000,
    delayFirst: true,
  });
  if (poll.data && poll.requestedAt && poll.requestedAt > own.at)
    setOwn({ data: poll.data, at: poll.requestedAt });
  const { domain, records, records_error, server_ips } = own.data;
  const connected = domain.dns === "cloudflare";
  const token = domain.cloudflare;

  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<"remove" | "disconnect" | null>(null);

  async function look(check: boolean) {
    const at = Date.now();
    setOwn({ data: await aegisApi.domainGet(name, check), at });
  }
  async function check() {
    try {
      await look(true);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const problems = domain.hosts.filter(
    (h) => (leadsAway(h) || h.state === "new") && nameAdvice(h),
  );
  const ip = server_ips[0];
  return (
    <>
      <SetCrumb segment={name} label={name} />
      <PageHeader
        title={name}
        back={{ href: "/domains", label: "Domains" }}
        meta={domain.primary ? <Tag>Primary</Tag> : undefined}
        actions={
          domain.primary ? undefined : (
            <Button
              variant="outline-danger"
              onClick={() => {
                if (domain.hosts.length === 0) setAsking("remove");
                else
                  toast.add({
                    type: "error",
                    title: `${name} is still in use`,
                    description: `By ${projectsOf(domain).join(", ")}. Take its names off there first.`,
                  });
              }}
            >
              <Trash2Icon aria-hidden />
              Remove
            </Button>
          )
        }
      />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-72 space-y-1">
            <CardTitle as="h2" className="flex flex-wrap items-center gap-2">
              Cloudflare
              <StatusBadge
                look={
                  TOKEN_STATUS[connected ? (token?.state ?? "unknown") : "none"]
                }
              />
            </CardTitle>
            <CardDescription>
              {!connected
                ? "Make this DNS record yourself, or connect Cloudflare and Aegis makes them."
                : (token?.detail ??
                  "Aegis makes a DNS record for every name that a project uses.")}
            </CardDescription>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            {connected ? (
              <>
                <ActionButton
                  variant="outline"
                  icon={<RefreshCwIcon aria-hidden />}
                  onAction={check}
                >
                  Check token
                </ActionButton>
                <Button
                  variant="outline"
                  onClick={() => setEditing({ domain })}
                >
                  Change token
                </Button>
                <Button
                  variant="outline-danger"
                  onClick={() => setAsking("disconnect")}
                >
                  <UnplugIcon aria-hidden />
                  Disconnect
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => setEditing({ domain })}>
                <CloudIcon aria-hidden />
                Connect Cloudflare
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <DefinitionList columns={4}>
            {connected ? (
              <>
                <Definition label="Zone">{token?.zone ?? "—"}</Definition>
                <Definition label="Token expires">
                  <Time
                    iso={token?.expires_on}
                    mode="day"
                    empty={token?.zone ? "Never" : "—"}
                  />
                </Definition>
                <Definition label="Last checked">
                  <Time iso={token?.checked_at} empty="—" />
                </Definition>
              </>
            ) : (
              <>
                <Definition label="Type">
                  {ip ? recordType(ip) : "A"}
                </Definition>
                <Definition label="Name" mono>
                  <span className="inline-flex items-center gap-1">
                    <span>*.{name}</span>
                    <CopyButton
                      value={`*.${name}`}
                      label="name"
                      size="icon-xs"
                    />
                  </span>
                </Definition>
              </>
            )}
            <Definition label="Points to" mono>
              {ip ? (
                <span className="inline-flex items-center gap-1">
                  <span>{ip}</span>
                  <CopyButton value={ip} label="address" size="icon-xs" />
                </span>
              ) : (
                "This server"
              )}
            </Definition>
          </DefinitionList>
        </CardContent>
      </Card>

      <Section
        id="names"
        title="Used by projects"
        actions={
          connected || domain.hosts.length === 0 ? undefined : (
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={check}
            >
              Check DNS
            </ActionButton>
          )
        }
      >
        <NamesTable
          label={`Names under ${name}`}
          hosts={domain.hosts}
          projectIds={projectIds}
        />
        {problems.length > 0 ? (
          <ul className="grid gap-1 px-1 text-sm text-muted-foreground">
            {problems.slice(0, 5).map((h) => (
              <li key={h.host}>
                <span className="font-mono text-xs text-foreground">
                  {h.host}
                </span>{" "}
                {nameAdvice(h)}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>

      {connected ? (
        <Section
          id="records"
          title="All DNS records"
          note={records.length > 0 ? plural(records.length, "record") : null}
        >
          <RecordsTable
            records={records}
            problem={
              records_error ||
              (token?.state === "refused" || token?.state === "unknown"
                ? "They can be read again once the token works."
                : "")
            }
          />
        </Section>
      ) : null}

      <DomainDialog
        editing={editing}
        known={[name]}
        ips={server_ips}
        onClose={() => setEditing(null)}
        onSaved={() => void look(false).catch(() => {})}
      />

      <ConfirmDialog
        open={asking === "disconnect"}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={`Disconnect ${name} from Cloudflare?`}
        description="Aegis forgets the token. The records it made stay, and from now on you change them."
        action="Disconnect"
        onConfirm={async () => {
          try {
            await aegisApi.domainSet(name, { dns: "manual" });
          } catch (err) {
            throw plainThrow(err);
          }
          toast.add({ type: "success", title: `Disconnected ${name}` });
          await look(false).catch(() => {});
        }}
      />
      <ConfirmDialog
        open={asking === "remove"}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={`Remove ${name}?`}
        description={
          connected && !(token?.state === "ok" || token?.state === "pending")
            ? "No project uses it. This token can't delete the DNS records Aegis made: do that at Cloudflare."
            : connected
              ? "No project uses it. Aegis deletes the DNS records it made there and forgets the token."
              : "No project uses it. Projects can no longer have names under it."
        }
        action="Remove domain"
        onConfirm={async () => {
          let left;
          try {
            left = await aegisApi.domainDelete(name);
          } catch (err) {
            throw plainThrow(err);
          }
          toast.add({
            type: left ? "warning" : "success",
            title: `Removed ${name}`,
            description: left?.warning,
          });
          router.push("/domains");
        }}
      />
    </>
  );
}

const NO_FILTERS = { record: "", type: "" };

const contentOf = (r: DnsRecord) =>
  r.priority === undefined ? r.content : `${r.priority} ${r.content}`;
const noteOf = (r: DnsRecord) =>
  r.by_aegis ? "Made by Aegis" : (r.comment ?? "");

function RecordsTable({
  records,
  problem,
}: {
  records: DnsRecord[];
  /** Why there are none to show. */
  problem: string;
}) {
  const [params, setParams, resetParams] = useSearchState(NO_FILTERS);
  const rows = useMemo(
    () => records.map((r, i) => ({ ...r, id: `${i}` })),
    [records],
  );
  const columns: Columns<DnsRecord & { id: string }> = useMemo(
    () => [
      {
        accessorKey: "type",
        header: "Type",
        meta: { width: "fit" },
        cell: ({ row }) => <Tag mono>{row.original.type}</Tag>,
      },
      {
        accessorKey: "name",
        header: "Name",
        meta: { hideable: false, minWidth: 200, grow: 2 },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs">
            {row.original.name}
          </span>
        ),
      },
      {
        id: "content",
        accessorFn: contentOf,
        header: "Content",
        meta: { minWidth: 200, grow: 3, wrap: "truncate" },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs">
            {contentOf(row.original)}
          </span>
        ),
      },
      {
        id: "proxied",
        accessorFn: (r) => (r.proxied ? "Proxied" : "Direct"),
        header: "Proxy",
        meta: { width: "fit", priority: 3 },
        cell: ({ row }) =>
          row.original.proxied ? (
            <Tag>Proxied</Tag>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "note",
        accessorFn: noteOf,
        header: "Note",
        meta: { minWidth: 140, grow: 2, priority: 3, wrap: "truncate" },
        cell: ({ row }) =>
          noteOf(row.original) || (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ],
    [],
  );
  const types = [...new Set(records.map((r) => r.type))].sort();
  const q = params.record.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (!params.type || r.type === params.type) &&
      (!q ||
        [r.name, contentOf(r), noteOf(r)].some((x) =>
          x.toLowerCase().includes(q),
        )),
  );
  const active = (q ? 1 : 0) + (params.type ? 1 : 0);
  // One page needs no search.
  const filters =
    rows.length > 20 || active > 0 ? (
      <FilterBar
        active={active}
        onClear={resetParams}
        search={
          <SearchInput
            id="records-search"
            aria-label="Search records"
            value={params.record}
            onChange={(record) => setParams({ record })}
            placeholder="Search records"
          />
        }
      >
        <FilterField
          id="records-type"
          label="Type"
          active={params.type !== ""}
          onClear={() => setParams({ type: "" })}
        >
          <SelectField
            id="records-type"
            labelledBy="records-type-label"
            icon={<ListIcon aria-hidden />}
            value={params.type || null}
            onValueChange={(next) => setParams({ type: next ?? "" })}
            options={types.map((t) => ({ value: t, label: t }))}
          />
        </FilterField>
      </FilterBar>
    ) : undefined;
  return (
    <DataTable
      filters={filters}
      steady={false}
      filterKey={`${q}|${params.type}`}
      urlState="records"
      label="DNS records"
      data={shown}
      columns={columns}
      getRowId={(r) => r.id}
      mobileRow={(r) => (
        <PhoneRow
          mono
          name={r.name}
          badge={<Tag mono>{r.type}</Tag>}
          facts={[contentOf(r), noteOf(r)].filter(Boolean)}
        />
      )}
      sortOptions={[]}
      showTotal={false}
      showPageSize={shown.length > 20}
      empty={
        active > 0 ? (
          <NoMatches what="records" />
        ) : (
          <EmptyState
            icon={ListIcon}
            title={problem ? "The records can't be read" : "No records"}
            description={problem || "Cloudflare has none for this domain."}
          />
        )
      }
    />
  );
}
