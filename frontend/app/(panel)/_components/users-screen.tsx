"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  KeyRoundIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SignalIcon,
  UsersIcon,
} from "lucide-react";

import { plainReason, plainSaveReason } from "@/lib/plain-error";
import { useOpenNew } from "@/app/(panel)/_components/use-open-new";
import { ActionButton } from "@/components/kit/action-button";
import { useNow } from "@/components/kit/ashy-context";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { DialogError } from "@/components/kit/form-errors";
import { LeaveGuardDialog, useCloseGuard } from "@/components/kit/leave-guard";
import { MultiSelect } from "@/components/kit/multi-select";
import { OverflowList } from "@/components/kit/overflow-list";
import { PageHeader } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { SearchInput } from "@/components/kit/search-input";
import { EmptyState, NoMatches } from "@/components/kit/states";
import {
  StatusBadge,
  defineStatuses,
  type StatusLook,
} from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useSearchState } from "@/hooks/use-search-state";
import {
  aegisApi,
  type AegisGroup,
  type AegisUser,
  type CAKey,
} from "@/lib/aegis-api";
import { isRotating, onOldCA } from "@/lib/ca-rotation";
import {
  CREDENTIAL_WARN_DAYS,
  expiryPhrase,
  expiryState,
  expiryTone,
  needsRenewal,
  shortLeft,
} from "@/lib/expiry";
import { day, num, plural } from "@/lib/format";
import { nameProblem } from "@/lib/identifier";
import { picksOf } from "@/lib/facets";
import { knownPicks } from "@/lib/picks";

const USER_STATUS = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

const OLD_CA = { value: "old-ca", label: "Certificate of the old Root CA" };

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

type CredentialChip = {
  key: string;
  name: string;
  /** Expired or about to: a phone row says it first. */
  urgent: boolean;
  look: StatusLook;
  title: string;
};

/**
 * One chip per credential the user holds: "mTLS · 12d", "Token · never",
 * "SSO". Warn within CREDENTIAL_WARN_DAYS of expiry, danger once expired; a
 * disabled user's chips are neutral (they let nobody in either way).
 */
function credentialChips(
  u: AegisUser,
  now: string | null,
  caKeys: CAKey[],
): CredentialChip[] {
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
      name,
      urgent: u.enabled && needsRenewal(state),
      look: {
        tone: u.enabled ? expiryTone(state) : "neutral",
        label: `${name} · ${shortLeft(iso, now)}`,
      },
      title: `${noun} ${expiryPhrase(iso, now)}${when}${u.enabled ? "" : "; user disabled"}`,
    });
  };
  if (u.mtls) add("mtls", "mTLS", "mTLS certificate", u.mtls.not_after);
  if (onOldCA(u, caKeys)) {
    chips.push({
      key: "old-ca",
      name: "Old CA",
      urgent: false,
      look: { tone: u.enabled ? "info" : "neutral", label: "Old CA" },
      title:
        "The certificate is of the old Root CA. It stops working when the rotation is finished",
    });
  }
  if (u.token) add("token", "Token", "API token", u.token.expires_at);
  if (u.sso) {
    chips.push({
      key: "sso",
      name: "SSO",
      urgent: false,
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

/** On a phone: what runs out first, then the groups and what is in order. */
function UserPhoneRow({
  user,
  now,
  caKeys,
}: {
  user: AegisUser;
  now: string | null;
  caKeys: CAKey[];
}) {
  const chips = credentialChips(user, now, caKeys);
  const calm = chips
    .filter((c) => !c.urgent && c.key !== "old-ca")
    .map((c) => c.name);
  return (
    <PhoneRow
      mono
      name={user.username}
      badge={
        <StatusBadge
          look={user.enabled ? USER_STATUS.enabled : USER_STATUS.disabled}
        />
      }
      facts={[
        ...chips
          .filter((c) => c.urgent)
          .map((c) => <StatusBadge key={c.key} look={c.look} />),
        ...(onOldCA(user, caKeys) ? ["Old CA"] : []),
        user.groups.join(", ") || "No groups",
        ...(chips.length === 0 ? ["No credentials"] : []),
        ...(calm.length > 0 ? [calm.join(", ")] : []),
        ...(user.note ? [user.note] : []),
      ]}
    />
  );
}

/** The filters as the address holds them: Back brings them all back. */
const NO_FILTERS = { q: "", group: "", credential: "", status: "" };

const STATUS_OPTIONS = [
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];

export function UsersScreen({
  initial,
  availableGroups,
  initialCAKeys,
}: {
  initial: AegisUser[];
  availableGroups: AegisGroup[];
  /** Two of them while the Root CA is being rotated. */
  initialCAKeys: CAKey[];
}) {
  const router = useRouter();
  const now = useNow();
  const [users, setUsers] = useState(initial);
  const [groupsCatalog, setGroupsCatalog] = useState(availableGroups);
  const [caKeys, setCAKeys] = useState(initialCAKeys);
  const [prevInitial, setPrevInitial] = useState({
    users: initial,
    groups: availableGroups,
    caKeys: initialCAKeys,
  });
  if (
    prevInitial.users !== initial ||
    prevInitial.groups !== availableGroups ||
    prevInitial.caKeys !== initialCAKeys
  ) {
    setPrevInitial({
      users: initial,
      groups: availableGroups,
      caKeys: initialCAKeys,
    });
    setCAKeys(initialCAKeys);
    setUsers(initial);
    setGroupsCatalog(availableGroups);
  }
  const [params, setParams, resetFilters] = useSearchState(NO_FILTERS);
  const query = params.q;
  const groupFilters = useMemo(() => picksOf(params.group), [params.group]);
  const credFilters = useMemo(
    () =>
      knownPicks(params.credential, [OLD_CA, ...CRED_OPTIONS]).filter(
        (c) => c !== OLD_CA.value || isRotating(caKeys),
      ),
    [params.credential, caKeys],
  );
  const statusFilters = useMemo(
    () => knownPicks(params.status, STATUS_OPTIONS),
    [params.status],
  );
  const onOld = users.filter((u) => onOldCA(u, caKeys)).length;

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  // `null`: as they came, the groups that every new user gets.
  const [newGroups, setNewGroups] = useState<string[] | null>(null);
  const groupsForNew =
    newGroups ??
    groupsCatalog.filter((g) => g.default_users).map((g) => g.name);
  const [newNote, setNewNote] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);
  const typed = [
    ...(newUsername.trim() ? ["Username"] : []),
    ...(newGroups !== null ? ["Groups"] : []),
    ...(newNote.trim() ? ["Note"] : []),
  ];
  const createGuard = useCloseGuard({
    open: createOpen,
    onOpenChange: setCreateOpen,
    dirty: typed.length > 0,
  });

  useOpenNew(() => setCreateOpen(true));

  async function refresh() {
    try {
      const [uData, gData, caData] = await Promise.all([
        aegisApi.usersList(),
        aegisApi.groupsList(),
        aegisApi.caList(),
      ]);
      setUsers(uData.users);
      setGroupsCatalog(gData.groups);
      setCAKeys(caData.ca_keys);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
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
      if (
        statusFilters.length > 0 &&
        !statusFilters.includes(u.enabled ? "enabled" : "disabled")
      )
        return false;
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
          if (c === OLD_CA.value) return onOldCA(u, caKeys);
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
  }, [users, query, groupFilters, credFilters, statusFilters, now, caKeys]);

  const activeFilters =
    (query.trim() ? 1 : 0) +
    (groupFilters.length > 0 ? 1 : 0) +
    (credFilters.length > 0 ? 1 : 0) +
    (statusFilters.length > 0 ? 1 : 0);

  const filterBar = (
    <FilterBar
      active={activeFilters}
      onClear={resetFilters}
      search={
        <SearchInput
          id="users-search"
          aria-label="Search users"
          value={query}
          onChange={(q) => setParams({ q })}
          placeholder="Search users"
        />
      }
    >
      <FilterField
        id="users-group"
        label="Group"
        active={groupFilters.length > 0}
        onClear={() => setParams({ group: "" })}
      >
        <MultiSelect
          id="users-group"
          labelledBy="users-group-label"
          icon={<LayersIcon aria-hidden />}
          noun="groups"
          value={groupFilters}
          onChange={(next) => setParams({ group: next.join(",") })}
          options={groupOptions}
        />
      </FilterField>
      <FilterField
        id="users-creds"
        label="Credential"
        active={credFilters.length > 0}
        onClear={() => setParams({ credential: "" })}
      >
        <MultiSelect
          id="users-creds"
          labelledBy="users-creds-label"
          icon={<KeyRoundIcon aria-hidden />}
          noun="credentials"
          value={credFilters}
          onChange={(next) => setParams({ credential: next.join(",") })}
          options={
            isRotating(caKeys) ? [OLD_CA, ...CRED_OPTIONS] : CRED_OPTIONS
          }
        />
      </FilterField>
      <FilterField
        id="users-status"
        label="Status"
        active={statusFilters.length > 0}
        onClear={() => setParams({ status: "" })}
      >
        <MultiSelect
          id="users-status"
          labelledBy="users-status-label"
          icon={<SignalIcon aria-hidden />}
          noun="statuses"
          value={statusFilters}
          onChange={(next) => setParams({ status: next.join(",") })}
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
        accessorKey: "note",
        header: "Note",
        meta: { grow: 2, priority: 2 },
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {row.original.note || "—"}
          </span>
        ),
      },
      {
        id: "groups",
        header: "Groups",
        meta: { grow: 3 },
        cell: ({ row }) => {
          const groups = row.original.groups;
          if (groups.length === 0) {
            return <span className="text-muted-foreground">—</span>;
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
        id: "credentials",
        header: "Credentials",
        cell: ({ row }) => {
          const chips = credentialChips(row.original, now, caKeys);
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
        meta: { priority: 3, align: "end" },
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
    [now, caKeys],
  );

  async function handleCreate() {
    if (createBusyRef.current) return;
    const wrong = nameProblem(newUsername, "The username");
    setCreateErr(null);
    setNameErr(wrong);
    if (wrong) {
      document.getElementById("new-user-name")?.focus();
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    try {
      const res = await aegisApi.userCreate({
        username: newUsername.trim(),
        groups: groupsForNew,
        note: newNote.trim(),
      });
      toast.add({
        type: "success",
        title: `Created user ${res.user.username}`,
      });
      // The dialog stays until its page is gone: closing it takes a step back in
      // the history, which would race this one.
      router.replace(`/users/${encodeURIComponent(res.user.username)}`);
    } catch (err) {
      setCreateErr(plainSaveReason(err));
      // A group may be gone: what is offered and picked follows.
      void aegisApi
        .groupsList()
        .then(({ groups }) => {
          setGroupsCatalog(groups);
          setNewGroups(
            (picked) =>
              picked?.filter((g) => groups.some((one) => one.name === g)) ??
              null,
          );
        })
        .catch(() => {});
      createBusyRef.current = false;
      setCreateBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Users"
        actions={
          <div className="flex items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
            <Button onClick={() => setCreateOpen(true)}>
              <PlusIcon aria-hidden />
              New user
            </Button>
          </div>
        }
      />

      {onOld > 0 ? (
        <Alert variant="info">
          <ShieldCheckIcon aria-hidden />
          <AlertTitle>
            {plural(onOld, "user")} still {onOld === 1 ? "has" : "have"} a
            certificate of the old Root CA
          </AlertTitle>
          <AlertDescription>
            It works until the rotation is finished. To give somebody a new one,
            rotate it on their page.
          </AlertDescription>
          {credFilters.includes(OLD_CA.value) ? null : (
            <AlertAction>
              <Button
                variant="outline"
                onClick={() =>
                  setParams({ ...NO_FILTERS, credential: OLD_CA.value })
                }
              >
                Show
              </Button>
            </AlertAction>
          )}
        </Alert>
      ) : null}

      <DataTable
        urlState
        data={filtered}
        columns={columns}
        getRowId={(u) => String(u.id)}
        filterKey={JSON.stringify([
          query,
          groupFilters,
          credFilters,
          statusFilters,
        ])}
        rowHref={(u) => `/users/${encodeURIComponent(u.username)}`}
        rowLabel={(u) => `Open ${u.username}`}
        mobileRow={(u) => <UserPhoneRow user={u} now={now} caKeys={caKeys} />}
        filters={filterBar}
        steady={false}
        showPageSize={filtered.length > 20}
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
          if (!open && createBusy) return;
          createGuard.onOpenChange(open);
        }}
        onOpenChangeComplete={(open) => {
          if (open) return;
          setNewUsername("");
          setNewGroups(null);
          setNewNote("");
          setCreateErr(null);
          setNameErr(null);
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
            </DialogHeader>
            <DialogBody>
              <DialogError message={createErr} />
              <Field data-invalid={Boolean(nameErr) || undefined}>
                <FieldLabel htmlFor="new-user-name">Username</FieldLabel>
                <Input
                  id="new-user-name"
                  aria-invalid={Boolean(nameErr) || undefined}
                  aria-describedby={nameErr ? "new-user-name-error" : undefined}
                  value={newUsername}
                  onChange={(e) => {
                    setNewUsername(e.target.value);
                    setCreateErr(null);
                    setNameErr(null);
                  }}
                />
                {nameErr ? (
                  <FieldError id="new-user-name-error">{nameErr}</FieldError>
                ) : (
                  <FieldDescription>
                    Small letters, digits, dots, hyphens and underscores.
                  </FieldDescription>
                )}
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
                  placeholder="No groups"
                  options={pickGroupOptions}
                  value={groupsForNew}
                  onChange={setNewGroups}
                  disabled={pickGroupOptions.length === 0}
                />
                <FieldDescription>
                  {pickGroupOptions.length === 0
                    ? "There are no groups yet. Create one under Groups first."
                    : "Without a group, every protected project is closed."}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="new-user-note" optional>
                  Note
                </FieldLabel>
                <Input
                  id="new-user-note"
                  maxLength={500}
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={createBusy}
                onClick={createGuard.close}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={createBusy}>
                Create user
              </ActionButton>
            </DialogFooter>
          </form>
          <LeaveGuardDialog guard={createGuard} changes={typed} />
        </DialogContent>
      </Dialog>
    </>
  );
}
