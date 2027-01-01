"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIcon,
  BoxesIcon,
  RefreshCwIcon,
  TagIcon,
  UserIcon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { DataTable, type Columns } from "@/components/kit/data-table";
import {
  FilterBar,
  FilterField,
  FilterToggle,
} from "@/components/kit/filter-bar";
import { DateRangeField } from "@/components/kit/date-range-field";
import { MultiSelect } from "@/components/kit/multi-select";
import { PageHeader } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { SearchInput } from "@/components/kit/search-input";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { Segmented } from "@/components/kit/segmented";
import { EmptyState, ErrorBlock, NoMatches } from "@/components/kit/states";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import { useSearchState } from "@/hooks/use-search-state";
import { aegisApi, type AuditEntry, type LogEvent } from "@/lib/aegis-api";
import { plainReason } from "@/lib/plain-error";
import { num } from "@/lib/format";
import { picksOf } from "@/lib/facets";
import {
  parseJsonDetails,
  parseKeyValueDetails,
  summarizeFields,
  type DetailField,
} from "@/lib/log-details";

const LEVEL = defineStatuses({
  info: { tone: "info", label: "info" },
  warn: { tone: "warn", label: "warn" },
  error: { tone: "danger", label: "error" },
});

type LogView = "audit" | "events";

type IndexedLogEvent = LogEvent & { _rowId: string };

/** The row whose details the dialog shows. */
type Inspected =
  | { kind: "audit"; entry: AuditEntry }
  | { kind: "event"; event: IndexedLogEvent };

function levelLook(level: string) {
  return level === "error"
    ? LEVEL.error
    : level === "warn"
      ? LEVEL.warn
      : LEVEL.info;
}

/** The Details cell: parsed fields as "key: value", else the raw text. */
function detailsText(
  fields: DetailField[],
  raw?: string,
  prefix?: (string | undefined)[],
) {
  const body =
    fields.length > 0
      ? summarizeFields(fields)
      : (raw ?? "").trim().replace(/^\{\}$/, "");
  return [...(prefix ?? []), body].filter(Boolean).join(" · ");
}

/** An inline span, so a phone row keeps it on the line of the other facts. */
function detailsCell(text: string) {
  return text ? (
    <span className="text-xs text-muted-foreground" title={text}>
      {text}
    </span>
  ) : null;
}

const targetText = (e: AuditEntry) =>
  e.target_id ? `${e.target_type}:${e.target_id}` : e.target_type;

const auditDetails = (e: AuditEntry) =>
  detailsText(parseJsonDetails(e.details_json), e.details_json);

const eventDetails = (e: LogEvent) =>
  detailsText(parseKeyValueDetails(e.detail), e.detail, [e.method, e.ip]);

/** On a phone: what happened and who did it, then to what and when. */
function AuditPhoneRow({ entry }: { entry: AuditEntry }) {
  return (
    <PhoneRow
      mono
      name={entry.action}
      badge={<Tag mono>{entry.actor}</Tag>}
      facts={[targetText(entry), auditDetails(entry)].filter(Boolean)}
      end={<Time iso={entry.timestamp} mode="slot" />}
    />
  );
}

function EventPhoneRow({ event }: { event: LogEvent }) {
  return (
    <PhoneRow
      mono
      name={event.event}
      badge={<StatusBadge look={levelLook(event.level)} />}
      facts={[event.actor, event.host, eventDetails(event)].filter(Boolean)}
      end={<Time iso={event.ts} mode="slot" />}
    />
  );
}

/** The view and both tables' filters, as the address holds them. */
const AUDIT_FILTERS = {
  q: "",
  actor: "",
  target: "",
  action: "",
  from: "",
  to: "",
  of: "",
};
const EVENT_FILTERS = { eq: "", level: "", source: "" };
const DEFAULTS = { view: "audit", ...AUDIT_FILTERS, ...EVENT_FILTERS };

/** How many entries one request brings; the API gives at most 500. */
const PAGE = 200;
const MAX_EVENTS = 500;
const MOST = 500;

/** The day (UTC), as the Time column shows it. */
const dayOf = (iso: string) => iso.slice(0, 10);

export function AuditScreen({
  initialOf,
  initialAudit,
  initialEvents,
}: {
  /** The one target that `initialAudit` is about, "user:alice"; "" for all. */
  initialOf: string;
  initialAudit: AuditEntry[];
  initialEvents: LogEvent[];
}) {
  const [params, setParams] = useSearchState(DEFAULTS);
  const view: LogView = params.view === "events" ? "events" : "audit";
  const [entries, setEntries] = useState(initialAudit);
  const [events, setEvents] = useState(initialEvents);
  // Whether the server has older ones than those on the page.
  const [olderAudit, setOlderAudit] = useState(initialAudit.length >= PAGE);
  const [olderEvents, setOlderEvents] = useState(initialEvents.length >= PAGE);
  const [prevInitial, setPrevInitial] = useState({
    audit: initialAudit,
    events: initialEvents,
  });
  if (
    prevInitial.audit !== initialAudit ||
    prevInitial.events !== initialEvents
  ) {
    setPrevInitial({ audit: initialAudit, events: initialEvents });
    setEntries(initialAudit);
    setEvents(initialEvents);
    setOlderAudit(initialAudit.length >= PAGE);
    setOlderEvents(initialEvents.length >= PAGE);
  }

  const query = params.q;
  const actors = useMemo(() => picksOf(params.actor), [params.actor]);
  const targetTypes = useMemo(() => picksOf(params.target), [params.target]);
  const actions = useMemo(() => picksOf(params.action), [params.action]);

  const { from, to, of } = params;
  const [loadedOf, setLoadedOf] = useState(initialOf);
  // A load failed: go on by hand, until something works or the dates change.
  const [failedFrom, setFailedFrom] = useState<string | null>(null);
  // A range that starts before what is here: get the rest of it.
  const oldest = entries.at(-1)?.timestamp;
  const short =
    view === "audit" && olderAudit && from !== "" && oldest !== undefined
      ? dayOf(oldest) >= from && failedFrom !== from
      : false;

  const eventQuery = params.eq;
  const levels = useMemo(() => picksOf(params.level), [params.level]);
  const components = useMemo(() => picksOf(params.source), [params.source]);

  const [inspected, setInspected] = useState<Inspected | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  function inspect(next: Inspected) {
    setInspected(next);
    setDetailsOpen(true);
  }

  const activeAuditId =
    detailsOpen && inspected?.kind === "audit"
      ? String(inspected.entry.id)
      : null;
  const activeEventId =
    detailsOpen && inspected?.kind === "event" ? inspected.event._rowId : null;

  async function refresh() {
    try {
      const [aRes, eRes] = await Promise.all([
        aegisApi.auditList({ limit: PAGE, of }),
        aegisApi.logsEvents({ limit: PAGE }),
      ]);
      setEntries(aRes.entries);
      setLoadedOf(of);
      setFailedFrom(null);
      setEvents(eRes.events);
      setOlderAudit(aRes.entries.length >= PAGE);
      setOlderEvents(eRes.events.length >= PAGE);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const loading = useRef(false);
  async function loadOlder(limit = PAGE) {
    if (loading.current) return;
    loading.current = true;
    try {
      if (view === "audit") {
        const last = entries.at(-1)?.id ?? 0;
        const res = await aegisApi.auditList({ limit, before: last, of });
        // A daemon from before 2.2 gives the newest ones again.
        const older = res.entries.filter((e) => e.id < last);
        // Another load may have brought them meanwhile.
        setEntries((now) => {
          const end = now.at(-1)?.id ?? 0;
          return [...now, ...older.filter((e) => e.id < end)];
        });
        setOlderAudit(older.length >= limit);
      } else {
        const res = await aegisApi.logsEvents({ limit: MAX_EVENTS });
        setEvents(res.events);
        setOlderEvents(res.events.length >= MAX_EVENTS);
      }
      setFailedFrom(null);
    } catch (err) {
      setFailedFrom(from);
      toast.add({ type: "error", title: plainReason(err) });
    } finally {
      loading.current = false;
    }
  }

  const latestLoad = useRef(loadOlder);
  useEffect(() => {
    latestLoad.current = loadOlder;
  });
  const reached = entries.length;
  useEffect(() => {
    if (short) void latestLoad.current(MOST);
  }, [short, reached]);
  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  });
  useEffect(() => {
    if (of !== loadedOf) void latestRefresh.current();
  }, [of, loadedOf]);

  const facets = useMemo(() => {
    const actorCounts = new Map<string, number>();
    const targetCounts = new Map<string, number>();
    const actionCounts = new Map<string, number>();
    for (const e of entries) {
      actorCounts.set(e.actor, (actorCounts.get(e.actor) ?? 0) + 1);
      targetCounts.set(
        e.target_type,
        (targetCounts.get(e.target_type) ?? 0) + 1,
      );
      actionCounts.set(e.action, (actionCounts.get(e.action) ?? 0) + 1);
    }
    const toOptions = (m: Map<string, number>) =>
      Array.from(m.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([value, count]) => ({ value, label: value, count }));
    return {
      actors: toOptions(actorCounts),
      targets: toOptions(targetCounts),
      actions: toOptions(actionCounts),
    };
  }, [entries]);

  const filteredAudit = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (from && dayOf(e.timestamp) < from) return false;
      if (to && dayOf(e.timestamp) > to) return false;
      if (actors.length > 0 && !actors.includes(e.actor)) return false;
      if (targetTypes.length > 0 && !targetTypes.includes(e.target_type))
        return false;
      if (actions.length > 0 && !actions.includes(e.action)) return false;
      if (!q) return true;
      return (
        e.actor.toLowerCase().includes(q) ||
        e.action.toLowerCase().includes(q) ||
        e.target_type.toLowerCase().includes(q) ||
        e.target_id.toLowerCase().includes(q) ||
        (e.details_json ?? "").toLowerCase().includes(q)
      );
    });
  }, [entries, query, actors, targetTypes, actions, from, to]);

  const activeAuditFilters =
    (query.trim() ? 1 : 0) +
    (actors.length > 0 ? 1 : 0) +
    (targetTypes.length > 0 ? 1 : 0) +
    (actions.length > 0 ? 1 : 0) +
    (from || to ? 1 : 0) +
    (of ? 1 : 0);

  const eventFacets = useMemo(() => {
    const levelCounts = new Map<string, number>();
    const compCounts = new Map<string, number>();
    for (const e of events) {
      levelCounts.set(e.level, (levelCounts.get(e.level) ?? 0) + 1);
      compCounts.set(e.component, (compCounts.get(e.component) ?? 0) + 1);
    }
    const toOptions = (m: Map<string, number>) =>
      Array.from(m.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([value, count]) => ({ value, label: value, count }));
    return {
      levels: toOptions(levelCounts),
      components: toOptions(compCounts),
    };
  }, [events]);

  const indexedEvents = useMemo(
    () =>
      events.map((e, idx) => ({
        ...e,
        _rowId: `${e.ts}-${e.event}-${idx}`,
      })),
    [events],
  );

  const filteredEvents = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return indexedEvents.filter((e) => {
      if (levels.length > 0 && !levels.includes(e.level)) return false;
      if (components.length > 0 && !components.includes(e.component))
        return false;
      if (!q) return true;
      return (
        e.event.toLowerCase().includes(q) ||
        (e.actor ?? "").toLowerCase().includes(q) ||
        (e.host ?? "").toLowerCase().includes(q) ||
        (e.detail ?? "").toLowerCase().includes(q) ||
        (e.ip ?? "").toLowerCase().includes(q)
      );
    });
  }, [indexedEvents, eventQuery, levels, components]);

  const activeEventFilters =
    (eventQuery.trim() ? 1 : 0) +
    (levels.length > 0 ? 1 : 0) +
    (components.length > 0 ? 1 : 0);

  const auditFilterBar = (
    <FilterBar
      active={activeAuditFilters}
      onClear={() => setParams(AUDIT_FILTERS)}
      search={
        <SearchInput
          id="audit-search"
          aria-label="Search audit log"
          value={query}
          onChange={(q) => setParams({ q })}
          placeholder="Search audit log"
        />
      }
    >
      <FilterField
        id="audit-date"
        label="Date"
        active={from !== "" || to !== ""}
        onClear={() => setParams({ from: "", to: "" })}
      >
        <DateRangeField
          id="audit-date"
          labelledBy="audit-date-label"
          direction="past"
          value={{ from, to }}
          onChange={(range) => setParams(range)}
        />
      </FilterField>
      <FilterField
        id="audit-actor"
        label="Actor"
        active={actors.length > 0}
        onClear={() => setParams({ actor: "" })}
      >
        <MultiSelect
          id="audit-actor"
          labelledBy="audit-actor-label"
          icon={<UserIcon aria-hidden />}
          noun="actors"
          value={actors}
          onChange={(next) => setParams({ actor: next.join(",") })}
          options={facets.actors}
        />
      </FilterField>
      <FilterField
        id="audit-target"
        label="Target"
        active={targetTypes.length > 0}
        onClear={() => setParams({ target: "" })}
      >
        <MultiSelect
          id="audit-target"
          labelledBy="audit-target-label"
          icon={<BoxesIcon aria-hidden />}
          noun="targets"
          value={targetTypes}
          onChange={(next) => setParams({ target: next.join(",") })}
          options={facets.targets}
        />
      </FilterField>
      <FilterField
        id="audit-action"
        label="Action"
        active={actions.length > 0}
        onClear={() => setParams({ action: "" })}
      >
        <MultiSelect
          id="audit-action"
          labelledBy="audit-action-label"
          icon={<TagIcon aria-hidden />}
          noun="actions"
          value={actions}
          onChange={(next) => setParams({ action: next.join(",") })}
          options={facets.actions}
        />
      </FilterField>
      {of ? (
        <FilterToggle
          id="audit-of"
          checked
          onCheckedChange={() => setParams({ of: "" })}
        >
          Only {of}
        </FilterToggle>
      ) : null}
    </FilterBar>
  );

  const eventFilterBar = (
    <FilterBar
      active={activeEventFilters}
      onClear={() => setParams(EVENT_FILTERS)}
      search={
        <SearchInput
          id="events-search"
          aria-label="Search daemon and auth events"
          value={eventQuery}
          onChange={(eq) => setParams({ eq })}
          placeholder="Search events"
        />
      }
    >
      <FilterField
        id="events-level"
        label="Level"
        active={levels.length > 0}
        onClear={() => setParams({ level: "" })}
      >
        <MultiSelect
          id="events-level"
          labelledBy="events-level-label"
          icon={<TagIcon aria-hidden />}
          noun="levels"
          value={levels}
          onChange={(next) => setParams({ level: next.join(",") })}
          options={eventFacets.levels}
        />
      </FilterField>
      <FilterField
        id="events-component"
        label="Source"
        active={components.length > 0}
        onClear={() => setParams({ source: "" })}
      >
        <MultiSelect
          id="events-component"
          labelledBy="events-component-label"
          icon={<BoxesIcon aria-hidden />}
          noun="sources"
          value={components}
          onChange={(next) => setParams({ source: next.join(",") })}
          options={eventFacets.components}
        />
      </FilterField>
    </FilterBar>
  );

  const auditColumns: Columns<AuditEntry> = useMemo(
    () => [
      {
        accessorKey: "timestamp",
        header: "Time (UTC)",
        meta: { width: "fit" },
        cell: ({ row }) => <Time iso={row.original.timestamp} mode="slot" />,
      },
      {
        accessorKey: "actor",
        header: "Actor",
        meta: { width: "fit" },
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.actor}</span>
        ),
      },
      {
        accessorKey: "action",
        header: "Action",
        meta: { width: "fit" },
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.action}
          </span>
        ),
      },
      {
        id: "target",
        header: "Target",
        meta: { minWidth: 140 },
        cell: ({ row }) => (
          <span className="font-mono text-xs">{targetText(row.original)}</span>
        ),
      },
      {
        accessorKey: "details_json",
        header: "Details",
        enableSorting: false,
        meta: { wrap: "truncate", priority: 2, minWidth: 140, grow: 2 },
        cell: ({ row }) => detailsCell(auditDetails(row.original)),
      },
    ],
    [],
  );

  const eventColumns: Columns<IndexedLogEvent> = useMemo(
    () => [
      {
        accessorKey: "ts",
        header: "Time (UTC)",
        meta: { width: "fit" },
        cell: ({ row }) => <Time iso={row.original.ts} mode="slot" />,
      },
      {
        accessorKey: "level",
        header: "Level",
        meta: { width: "fit" },
        cell: ({ row }) => <StatusBadge look={levelLook(row.original.level)} />,
      },
      {
        accessorKey: "event",
        header: "Event",
        meta: { width: "fit" },
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.event}
          </span>
        ),
      },
      {
        accessorKey: "actor",
        header: "User",
        meta: { width: "fit" },
        cell: ({ row }) =>
          row.original.actor ? (
            <span className="font-mono text-xs">{row.original.actor}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "host",
        header: "Host",
        meta: { minWidth: 140 },
        cell: ({ row }) =>
          row.original.host ? (
            <span className="font-mono text-xs">{row.original.host}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "detail",
        header: "Details",
        enableSorting: false,
        meta: { wrap: "truncate", priority: 2, minWidth: 140, grow: 2 },
        cell: ({ row }) => detailsCell(eventDetails(row.original)),
      },
    ],
    [],
  );

  const more = short ? (
    <p role="status" className="text-center text-sm text-muted-foreground">
      Loading older entries...
    </p>
  ) : (view === "audit" ? olderAudit : olderEvents) ? (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
      <span>
        {view === "audit"
          ? `Only the newest ${num(entries.length)} entries are loaded and searched.`
          : `Only the newest ${num(events.length)} events are loaded and searched.`}
      </span>
      {view === "audit" || events.length < MAX_EVENTS ? (
        <ActionButton variant="outline" onAction={() => loadOlder()}>
          Load older
        </ActionButton>
      ) : null}
    </div>
  ) : null;

  return (
    <>
      <PageHeader
        title="Logs"
        actions={
          <>
            <Segmented<LogView>
              label="Log view"
              value={view}
              onChange={(next) => setParams({ view: next })}
              options={[
                { value: "audit", label: "Audit log" },
                { value: "events", label: "Events" },
              ]}
            />
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
          </>
        }
      />

      {view === "audit" ? (
        <DataTable
          key="audit"
          urlState="audit"
          data={filteredAudit}
          columns={auditColumns}
          getRowId={(e) => String(e.id)}
          filterKey={JSON.stringify([
            query,
            actors,
            targetTypes,
            actions,
            from,
            to,
            of,
          ])}
          onRowOpen={(entry) => inspect({ kind: "audit", entry })}
          activeRowId={activeAuditId}
          rowLabel={(e) => `Show details of ${e.action} by ${e.actor}`}
          mobileRow={(entry) => <AuditPhoneRow entry={entry} />}
          filters={auditFilterBar}
          steady={false}
          showPageSize={filteredAudit.length > 20}
          empty={
            activeAuditFilters > 0 ? (
              <NoMatches
                what={olderAudit ? "loaded audit entries" : "audit entries"}
              />
            ) : (
              <EmptyState
                icon={ActivityIcon}
                title="No audit entries yet"
                description="Actions taken through sudo aegis or this panel will appear here."
              />
            )
          }
        />
      ) : (
        <DataTable
          key="events"
          urlState="events"
          data={filteredEvents}
          columns={eventColumns}
          getRowId={(e) => e._rowId}
          filterKey={JSON.stringify([eventQuery, levels, components])}
          onRowOpen={(event) => inspect({ kind: "event", event })}
          activeRowId={activeEventId}
          rowLabel={(e) => `Show details of ${e.event}`}
          mobileRow={(event) => <EventPhoneRow event={event} />}
          filters={eventFilterBar}
          steady={false}
          showPageSize={filteredEvents.length > 20}
          empty={
            activeEventFilters > 0 ? (
              <NoMatches what={olderEvents ? "loaded events" : "events"} />
            ) : (
              <EmptyState
                icon={ActivityIcon}
                title="No daemon or auth events yet"
                description="Authentication decisions, SSO logins, and daemon lifecycle events appear here."
              />
            )
          }
        />
      )}

      {more}

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent size="lg">
          {inspected ? (
            <>
              <DialogHeader>
                <DialogTitle translate="no">
                  {inspected.kind === "audit"
                    ? inspected.entry.action
                    : inspected.event.event}
                </DialogTitle>
                <DialogDescription>
                  {inspected.kind === "audit"
                    ? "Audit entry"
                    : "Daemon & auth event"}{" "}
                  ·{" "}
                  <Time
                    iso={
                      inspected.kind === "audit"
                        ? inspected.entry.timestamp
                        : inspected.event.ts
                    }
                    mode="stamp"
                  />
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                <LogDetailsBody inspected={inspected} />
              </DialogBody>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The details body: fixed fields, then the parsed details. */
function LogDetailsBody({ inspected }: { inspected: Inspected }) {
  const audit = inspected.kind === "audit" ? inspected.entry : null;
  const event = inspected.kind === "event" ? inspected.event : null;
  const given = (audit ? audit.details_json : event?.detail) ?? "";
  const raw = given.trim() === "{}" ? "" : given;
  const fields = audit ? parseJsonDetails(raw) : parseKeyValueDetails(raw);

  return (
    <>
      <DefinitionList columns={2}>
        {audit ? (
          <>
            <Definition label="Actor">
              <Tag mono>{audit.actor}</Tag>
            </Definition>
            <Definition label="Target" mono>
              {targetText(audit)}
            </Definition>
          </>
        ) : event ? (
          <>
            <Definition label="Level">
              <StatusBadge look={levelLook(event.level)} />
            </Definition>
            {event.component ? (
              <Definition label="Source" mono>
                {event.component}
              </Definition>
            ) : null}
            {event.actor ? (
              <Definition label="User">
                <Tag mono>{event.actor}</Tag>
              </Definition>
            ) : null}
            {event.host ? (
              <Definition label="Host" mono>
                {event.host}
              </Definition>
            ) : null}
            {event.method ? (
              <Definition label="Method" mono>
                {event.method}
              </Definition>
            ) : null}
            {event.ip ? (
              <Definition label="IP" mono>
                {event.ip}
              </Definition>
            ) : null}
          </>
        ) : null}
      </DefinitionList>

      <Separator />
      {fields.length > 0 ? (
        <DefinitionList columns={2}>
          {fields.map((field) => (
            <Definition
              key={field.key}
              label={field.key}
              mono
              span={field.multiline || field.value.length > 40}
            >
              {field.multiline ? (
                <ErrorBlock label={field.key}>{field.value}</ErrorBlock>
              ) : (
                field.value
              )}
            </Definition>
          ))}
        </DefinitionList>
      ) : !raw.trim() ? (
        <p className="text-sm text-muted-foreground">No details.</p>
      ) : null}
      {raw.trim() && fields.length === 0 ? (
        <DefinitionList columns={1}>
          <Definition label="Raw details">
            <ErrorBlock label="raw details">{raw}</ErrorBlock>
          </Definition>
        </DefinitionList>
      ) : null}
    </>
  );
}
