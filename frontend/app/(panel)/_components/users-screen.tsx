"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  KeyRoundIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  SignalIcon,
  UsersIcon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { useNow } from "@/components/kit/ashy-context";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { MultiSelect } from "@/components/kit/multi-select";
import { PageHeader } from "@/components/kit/page-header";
import { SearchInput } from "@/components/kit/search-input";
import { SelectField } from "@/components/kit/select-field";
import { EmptyState, NoMatches } from "@/components/kit/states";
import {
  StatusBadge,
  defineStatuses,
  type StatusLook,
} from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { aegisApi, type AegisGroup, type AegisUser } from "@/lib/aegis-api";
import { describeError } from "@/lib/api";
import {
  CREDENTIAL_WARN_DAYS,
  expiryPhrase,
  expiryState,
  expiryTone,
  needsRenewal,
  shortLeft,
} from "@/lib/expiry";
import { day, num } from "@/lib/format";

const USER_STATUS = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

const CRED_OPTIONS = [
  { value: "mtls", label: "mTLS" },
  { value: "token", label: "Token" },
  { value: "sso", label: "SSO" },
  {
    value: "expiring",
    label: `Expiring within ${CREDENTIAL_WARN_DAYS}d or expired`,
  },
  { value: "none", label: "No credentials" },
];

type CredentialChip = { key: string; look: StatusLook; title: string };

/**
 * One chip per credential the user holds: "mTLS · 12d", "Token · never",
 * "SSO". Warn within CREDENTIAL_WARN_DAYS of expiry, danger once expired; a
 * disabled user's chips are neutral (they let nobody in either way).
 */
function credentialChips(u: AegisUser, now: string | null): CredentialChip[] {
  const chips: CredentialChip[] = [];
  const add = (
    key: string,
    name: string,
    noun: string,
    iso: string | null | undefined,
  ) => {
    const state = expiryState(iso, now);
    const when = iso ? ` (${day(iso, now ?? undefined)})` : "";
    chips.push({
      key,
      look: {
        tone: u.enabled ? expiryTone(state) : "neutral",
        label: `${name} · ${shortLeft(iso, now)}`,
      },
      title: `${noun} ${expiryPhrase(iso, now)}${when}${u.enabled ? "" : "; user disabled"}`,
    });
  };
  if (u.mtls) add("mtls", "mTLS", "mTLS certificate", u.mtls.not_after);
  if (u.token) add("token", "Token", "API token", u.token.expires_at);
  if (u.sso) {
    chips.push({
      key: "sso",
      look: { tone: u.enabled ? "ok" : "neutral", label: "SSO" },
      title: `SSO password set${u.enabled ? "" : "; user disabled"}`,
    });
  }
  return chips;
}

/** An mTLS certificate or token expired or within CREDENTIAL_WARN_DAYS of it. */
function hasExpiringCredential(u: AegisUser, now: string | null): boolean {
  return (
    (u.mtls != null && needsRenewal(expiryState(u.mtls.not_after, now))) ||
    (u.token != null && needsRenewal(expiryState(u.token.expires_at, now)))
  );
}

const STATUS_OPTIONS = [
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];

export function UsersScreen({
  initial,
  availableGroups,
}: {
  initial: AegisUser[];
  availableGroups: AegisGroup[];
}) {
  const router = useRouter();
  const now = useNow();
  const [users, setUsers] = useState(initial);
  const [groupsCatalog, setGroupsCatalog] = useState(availableGroups);
  const [prevInitial, setPrevInitial] = useState({
    users: initial,
    groups: availableGroups,
  });
  if (
    prevInitial.users !== initial ||
    prevInitial.groups !== availableGroups
  ) {
    setPrevInitial({ users: initial, groups: availableGroups });
    setUsers(initial);
    setGroupsCatalog(availableGroups);
  }
  const [query, setQuery] = useState("");
  const [groupFilters, setGroupFilters] = useState<string[]>([]);
  const [credFilters, setCredFilters] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [newGroups, setNewGroups] = useState<string[]>([]);
  const [newNote, setNewNote] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);

  function closeCreate() {
    if (createBusy) return;
    setCreateOpen(false);
    setCreateErr(null);
  }

  async function refresh() {
    try {
      const [uData, gData] = await Promise.all([
        aegisApi.usersList(),
        aegisApi.groupsList(),
      ]);
      setUsers(uData.users);
      setGroupsCatalog(gData.groups);
    } catch (err) {
      toast.add({ type: "error", title: describeError(err) });
    }
  }

  const pickGroupOptions = useMemo(
    () => groupsCatalog.map((g) => ({ value: g.name, label: g.name })),
    [groupsCatalog],
  );

  const groupOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of users) {
      for (const g of u.groups) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, count]) => ({ value, label: value, count }));
  }, [users]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === "enabled" && !u.enabled) return false;
      if (statusFilter === "disabled" && u.enabled) return false;
      if (
        groupFilters.length > 0 &&
        !groupFilters.some((g) => u.groups.includes(g))
      ) {
        return false;
      }
      if (credFilters.length > 0) {
        const hasMatch = credFilters.some((c) => {
          if (c === "mtls") return Boolean(u.mtls);
          if (c === "token") return Boolean(u.token);
          if (c === "sso") return Boolean(u.sso);
          if (c === "none") return !u.mtls && !u.token && !u.sso;
          if (c === "expiring") return hasExpiringCredential(u, now);
          return false;
        });
        if (!hasMatch) return false;
      }
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.groups.some((g) => g.toLowerCase().includes(q)) ||
        u.note.toLowerCase().includes(q)
      );
    });
  }, [users, query, groupFilters, credFilters, statusFilter, now]);

  const activeFilters =
    (query.trim() ? 1 : 0) +
    (groupFilters.length > 0 ? 1 : 0) +
    (credFilters.length > 0 ? 1 : 0) +
    (statusFilter ? 1 : 0);

  function resetFilters() {
    setQuery("");
    setGroupFilters([]);
    setCredFilters([]);
    setStatusFilter(null);
  }

  const filterBar = (
    <FilterBar
      active={activeFilters}
      onClear={resetFilters}
      search={
        <SearchInput
          id="users-search"
          aria-label="Search users"
          value={query}
          onChange={setQuery}
          placeholder="Search users"
        />
      }
    >
      <FilterField
        id="users-group"
        label="Group"
        active={groupFilters.length > 0}
        onClear={() => setGroupFilters([])}
      >
        <MultiSelect
          id="users-group"
          labelledBy="users-group-label"
          icon={<LayersIcon aria-hidden />}
          noun="groups"
          value={groupFilters}
          onChange={setGroupFilters}
          options={groupOptions}
        />
      </FilterField>
      <FilterField
        id="users-creds"
        label="Credential"
        active={credFilters.length > 0}
        onClear={() => setCredFilters([])}
      >
        <MultiSelect
          id="users-creds"
          labelledBy="users-creds-label"
          icon={<KeyRoundIcon aria-hidden />}
          noun="credentials"
          value={credFilters}
          onChange={setCredFilters}
          options={CRED_OPTIONS}
        />
      </FilterField>
      <FilterField
        id="users-status"
        label="Status"
        active={statusFilter !== null}
        onClear={() => setStatusFilter(null)}
      >
        <SelectField
          id="users-status"
          labelledBy="users-status-label"
          icon={<SignalIcon aria-hidden />}
          value={statusFilter}
          onValueChange={setStatusFilter}
          options={STATUS_OPTIONS}
        />
      </FilterField>
    </FilterBar>
  );

  const columns: Columns<AegisUser> = useMemo(
    () => [
      {
        accessorKey: "username",
        header: "User",
        cell: ({ row }) => (
          <span className="font-mono font-medium">{row.original.username}</span>
        ),
      },
      {
        id: "groups",
        header: "Groups",
        cell: ({ row }) => {
          const groups = row.original.groups;
          if (groups.length === 0) {
            return <span className="text-muted-foreground">—</span>;
          }
          return (
            <div className="flex flex-wrap items-center gap-1">
              {groups.map((g) => (
                <Tag key={g} mono>
                  {g}
                </Tag>
              ))}
            </div>
          );
        },
      },
      {
        id: "credentials",
        header: "Credentials",
        cell: ({ row }) => {
          const chips = credentialChips(row.original, now);
          if (chips.length === 0)
            return <Tag variant="dashed">None issued</Tag>;
          return (
            <div className="flex flex-wrap items-center gap-1">
              {chips.map((c) => (
                <StatusBadge key={c.key} look={c.look} title={c.title} />
              ))}
            </div>
          );
        },
      },
      {
        accessorKey: "active_sessions",
        meta: { priority: 3 },
        header: "Sessions",
        cell: ({ row }) => (
          <span className="tabular-nums">
            {num(row.original.active_sessions)}
          </span>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge
            look={
              row.original.enabled ? USER_STATUS.enabled : USER_STATUS.disabled
            }
          />
        ),
      },
    ],
    [now],
  );

  async function handleCreate() {
    if (createBusyRef.current) return;
    createBusyRef.current = true;
    setCreateErr(null);
    setCreateBusy(true);
    try {
      const res = await aegisApi.userCreate({
        username: newUsername.trim(),
        groups: newGroups,
        note: newNote.trim(),
      });
      toast.add({
        type: "success",
        title: `Created user ${res.user.username}`,
      });
      setCreateOpen(false);
      setNewUsername("");
      setNewGroups([]);
      setNewNote("");
      router.push(`/users/${encodeURIComponent(res.user.username)}`);
    } catch (err) {
      setCreateErr(describeError(err));
    } finally {
      createBusyRef.current = false;
      setCreateBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Users"
        description="Unified identities with groups and up to one mTLS certificate, API token, and SSO login each."
        actions={
          <div className="flex items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
            <Button
              onClick={() => {
                setCreateErr(null);
                setCreateOpen(true);
              }}
            >
              <PlusIcon aria-hidden />
              New user
            </Button>
          </div>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(u) => String(u.id)}
        filterKey={JSON.stringify([
          query,
          groupFilters,
          credFilters,
          statusFilter,
        ])}
        rowHref={(u) => `/users/${encodeURIComponent(u.username)}`}
        rowLabel={(u) => `Open ${u.username}`}
        filters={filterBar}
        empty={
          activeFilters > 0 ? (
            <NoMatches what="users" />
          ) : (
            <EmptyState
              icon={UsersIcon}
              title="No users yet"
              description="Create a user, assign groups, then issue mTLS, token, or SSO credentials."
            />
          )
        }
      />

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open) closeCreate();
          else setCreateOpen(true);
        }}
      >
        <DialogContent>
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreate();
            }}
          >
            <DialogHeader>
              <DialogTitle>New user</DialogTitle>
              <DialogDescription>
                Create an identity first, then issue its mTLS certificate,
                token, or SSO password on the user profile.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              {createErr ? (
                <div
                  role="alert"
                  className="rounded-lg border border-danger-edge bg-danger-bg px-3 py-2 text-sm text-danger-fg"
                >
                  {createErr}
                </div>
              ) : null}
              <Field>
                <FieldLabel htmlFor="new-user-name">Username</FieldLabel>
                <Input
                  id="new-user-name"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="alice or billing-worker"
                />
                <FieldDescription>
                  Lowercase letters, digits, ., _, -. &quot;root&quot; is
                  reserved for CLI.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel
                  id="new-user-groups-label"
                  htmlFor="new-user-groups"
                >
                  Groups
                </FieldLabel>
                <MultiSelect
                  id="new-user-groups"
                  labelledBy="new-user-groups-label"
                  icon={<LayersIcon aria-hidden />}
                  noun="groups"
                  placeholder="No groups (optional)"
                  options={pickGroupOptions}
                  value={newGroups}
                  onChange={setNewGroups}
                  disabled={pickGroupOptions.length === 0}
                />
                <FieldDescription>
                  {pickGroupOptions.length === 0
                    ? "No groups exist yet (create them under Control Plane → Groups). A user without groups cannot access protected projects."
                    : "Optional. A user without groups cannot access any protected project."}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="new-user-note">Note</FieldLabel>
                <Input
                  id="new-user-note"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder="Optional note"
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={createBusy}
                onClick={closeCreate}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={createBusy}>
                Create user
              </ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
