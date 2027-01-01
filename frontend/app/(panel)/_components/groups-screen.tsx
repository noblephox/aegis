"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LayersIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SignalIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";

import { useOpenNew } from "@/app/(panel)/_components/use-open-new";
import { GroupMembersDialog } from "@/app/(panel)/_components/group-members-dialog";
import {
  isConflict,
  plainReason,
  plainSaveReason,
  plainThrow,
} from "@/lib/plain-error";
import { ActionButton } from "@/components/kit/action-button";
import { BulkButton, useBulkRunner } from "@/components/kit/bulk-bar";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { DialogError } from "@/components/kit/form-errors";
import { LeaveGuardDialog, useCloseGuard } from "@/components/kit/leave-guard";
import { PageHeader } from "@/components/kit/page-header";
import { PhoneRow } from "@/components/kit/phone-row";
import { RowMenu, rowMenuOpeners } from "@/components/kit/row-menu";
import { SearchInput } from "@/components/kit/search-input";
import { MultiSelect } from "@/components/kit/multi-select";
import { EmptyState, NoMatches } from "@/components/kit/states";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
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
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useRowSelection } from "@/hooks/use-row-selection";
import { useSearchState } from "@/hooks/use-search-state";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import {
  aegisApi,
  type AegisGroup,
  type AegisGroupDetail,
} from "@/lib/aegis-api";
import { num, plural } from "@/lib/format";
import { nameProblem } from "@/lib/identifier";
import { groupsLockout, type OperatorContext } from "@/lib/lockout";
import { knownPicks } from "@/lib/picks";

const USAGE_OPTIONS = [
  { value: "used", label: "Assigned" },
  { value: "unused", label: "Unused" },
];

/** The filters as the address holds them: Back brings them all back. */
const NO_FILTERS = { q: "", usage: "" };

const inUse = (g: AegisGroup) => g.user_count > 0 || g.project_count > 0;

type Defaults = Pick<AegisGroup, "default_users" | "default_projects">;
const NO_DEFAULTS: Defaults = { default_users: false, default_projects: false };

/** An older Aegis does not send them. */
const defaultsOf = (g: AegisGroup): Defaults => ({
  default_users: Boolean(g.default_users),
  default_projects: Boolean(g.default_projects),
});
const changedDefaults = (a: Defaults, b: Defaults) =>
  a.default_users !== Boolean(b.default_users) ||
  a.default_projects !== Boolean(b.default_projects);
const defaultTags = (g: Defaults) => [
  ...(g.default_users ? ["New users"] : []),
  ...(g.default_projects ? ["New projects"] : []),
];

/** What is added to the group from now on; who is in it already stays. */
function DefaultSwitches({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Defaults;
  onChange: (value: Defaults) => void;
}) {
  return (
    <>
      {(
        [
          ["default_users", "Add to every new user"],
          ["default_projects", "Add to every new project"],
        ] as const
      ).map(([key, label]) => (
        <Field key={key} orientation="horizontal">
          <Switch
            id={`${id}-${key}`}
            checked={value[key]}
            onCheckedChange={(on) => onChange({ ...value, [key]: on })}
          />
          <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
        </Field>
      ))}
    </>
  );
}

/** "alice, bob, carol and 59 more" */
function someOf(names: readonly string[], most = 6) {
  const rest = names.length - most;
  return rest > 1
    ? `${names.slice(0, most).join(", ")} and ${rest} more`
    : names.join(", ");
}

/** Who loses what when the group goes, by name once `detail` is there. */
function usageText(group: AegisGroup, detail: AegisGroupDetail | null) {
  const parts: string[] = [];
  const users = detail?.users.length ?? group.user_count;
  const projects = detail?.projects.length ?? group.project_count;
  if (users > 0)
    parts.push(
      `${plural(users, "user")} will lose it${detail ? `: ${someOf(detail.users)}` : ""}.`,
    );
  if (projects > 0)
    parts.push(
      `${plural(projects, "project")} will no longer let it in${detail ? `: ${someOf(detail.projects)}` : ""}.`,
    );
  return parts.join(" ");
}

export function GroupsScreen({
  initial,
  operator,
}: {
  initial: AegisGroup[];
  /** The signed-in operator, for the self-lockout check. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const [groups, setGroups] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setGroups(initial);
  }
  const [params, setParams, resetFilters] = useSearchState(NO_FILTERS);
  const query = params.q;
  const usageFilters = useMemo(
    () => knownPicks(params.usage, USAGE_OPTIONS),
    [params.usage],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newDefaults, setNewDefaults] = useState(NO_DEFAULTS);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);

  const [editTarget, setEditTarget] = useState<AegisGroup | null>(null);
  const [editDesc, setEditDesc] = useState("");
  const [editDefaults, setEditDefaults] = useState(NO_DEFAULTS);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const editBusyRef = useRef(false);

  const createChanges = [
    ...(newName.trim() ? ["Name"] : []),
    ...(newDesc.trim() ? ["Description"] : []),
    ...(changedDefaults(newDefaults, NO_DEFAULTS) ? ["Defaults"] : []),
  ];
  const createGuard = useCloseGuard({
    open: createOpen,
    onOpenChange: setCreateOpen,
    dirty: createChanges.length > 0,
  });
  const editChanges = editTarget
    ? [
        ...(editDesc.trim() !== editTarget.description.trim()
          ? ["Description"]
          : []),
        ...(changedDefaults(editDefaults, editTarget) ? ["Defaults"] : []),
      ]
    : [];
  const editChanged = editChanges.length > 0;
  const editGuard = useCloseGuard({
    open: editTarget !== null,
    onOpenChange: (open) => {
      if (!open) setEditTarget(null);
    },
    dirty: editChanged,
  });

  const [members, setMembers] = useState<AegisGroup | null>(null);
  const [deleteNames, setDeleteNames] = useState<string[]>([]);
  const [menuOpenName, setMenuOpenName] = useState<string | null>(null);
  const bulk = useBulkRunner();

  /** Looks again, after a success or a failure: the list shows what is true. */
  const reload = () =>
    aegisApi
      .groupsList()
      .then((data) => setGroups(data.groups))
      .catch(() => {});

  useOpenNew(() => setCreateOpen(true));

  async function refresh() {
    try {
      const data = await aegisApi.groupsList();
      setGroups(data.groups);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (
        usageFilters.length > 0 &&
        !usageFilters.includes(inUse(g) ? "used" : "unused")
      )
        return false;
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        g.description.toLowerCase().includes(q)
      );
    });
  }, [groups, query, usageFilters]);

  const rowIds = useMemo(() => filtered.map((g) => g.name), [filtered]);
  const selection = useRowSelection({
    resetKey: `${query}|${usageFilters.join()}`,
    rowIds,
  });

  const groupByName = useMemo(
    () => new Map(groups.map((g) => [g.name, g])),
    [groups],
  );

  const activeFilters =
    (query.trim() ? 1 : 0) + (usageFilters.length > 0 ? 1 : 0);

  const filterBar = (
    <FilterBar
      active={activeFilters}
      onClear={resetFilters}
      search={
        <SearchInput
          id="groups-search"
          aria-label="Search groups"
          value={query}
          onChange={(q) => setParams({ q })}
          placeholder="Search groups"
        />
      }
    >
      <FilterField
        id="groups-usage"
        label="Usage"
        active={usageFilters.length > 0}
        onClear={() => setParams({ usage: "" })}
      >
        <MultiSelect
          id="groups-usage"
          labelledBy="groups-usage-label"
          icon={<SignalIcon aria-hidden />}
          noun="uses"
          value={usageFilters}
          onChange={(next) => setParams({ usage: next.join(",") })}
          options={USAGE_OPTIONS}
        />
      </FilterField>
    </FilterBar>
  );

  const rowMenu = useCallback(
    (g: AegisGroup) => (
      <RowMenu
        label={`Actions for group ${g.name}`}
        open={menuOpenName === g.name}
        onOpenChange={(open) => setMenuOpenName(open ? g.name : null)}
        items={[
          {
            label: "Show members",
            icon: UsersIcon,
            onSelect: () => setMembers(g),
          },
          {
            label: "Edit",
            icon: PencilIcon,
            onSelect: () => {
              setEditErr(null);
              setEditTarget(g);
              setEditDesc(g.description);
              setEditDefaults(defaultsOf(g));
            },
          },
          {
            label: "Delete",
            icon: Trash2Icon,
            destructive: "dialog",
            onSelect: () => setDeleteNames([g.name]),
          },
        ]}
      />
    ),
    [menuOpenName],
  );

  const columns: Columns<AegisGroup> = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Group",
        cell: ({ row }) => (
          <span className="font-mono font-medium">{row.original.name}</span>
        ),
      },
      {
        accessorKey: "description",
        header: "Description",
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {row.original.description || "—"}
          </span>
        ),
      },
      {
        id: "defaults",
        accessorFn: (g) => defaultTags(g).join(", "),
        header: "Default for",
        meta: { width: "fit", priority: 2 },
        cell: ({ row }) => {
          const tags = defaultTags(row.original);
          return tags.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <div className="flex items-center gap-1">
              {tags.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
            </div>
          );
        },
      },
      {
        accessorKey: "user_count",
        header: "Users",
        meta: { align: "end" },
        cell: ({ row }) => (
          <span className="tabular-nums">{num(row.original.user_count)}</span>
        ),
      },
      {
        accessorKey: "project_count",
        header: "Projects",
        meta: { align: "end" },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {num(row.original.project_count)}
          </span>
        ),
      },
      {
        accessorKey: "created_at",
        meta: { priority: 3 },
        header: "Created",
        cell: ({ row }) => <Time iso={row.original.created_at} mode="day" />,
      },
      {
        id: "actions",
        header: "",
        meta: { cellKind: "menu", align: "end", hideable: false },
        cell: ({ row }) => rowMenu(row.original),
      },
    ],
    [rowMenu],
  );

  async function handleCreate() {
    if (createBusyRef.current) return;
    const wrong = nameProblem(newName);
    setCreateErr(null);
    setNameErr(wrong);
    if (wrong) {
      document.getElementById("new-group-name")?.focus();
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    try {
      const res = await aegisApi.groupCreate({
        name: newName.trim(),
        description: newDesc.trim(),
        ...newDefaults,
      });
      toast.add({
        type: "success",
        title: `Created group ${res.group.name}`,
      });
      await reload();
      setCreateOpen(false);
      router.refresh();
    } catch (err) {
      setCreateErr(plainSaveReason(err));
      void reload();
    } finally {
      createBusyRef.current = false;
      setCreateBusy(false);
    }
  }

  async function handleEdit() {
    if (!editTarget || editBusyRef.current) return;
    if (!editChanged) {
      setEditTarget(null);
      return;
    }
    const was = defaultsOf(editTarget);
    editBusyRef.current = true;
    setEditErr(null);
    setEditBusy(true);
    try {
      await aegisApi.groupUpdate(editTarget.name, {
        ...(editDesc.trim() !== editTarget.description.trim()
          ? { description: editDesc.trim() }
          : {}),
        // One alone: somebody may have changed the other meanwhile.
        ...(editDefaults.default_users !== was.default_users
          ? { default_users: editDefaults.default_users }
          : {}),
        ...(editDefaults.default_projects !== was.default_projects
          ? { default_projects: editDefaults.default_projects }
          : {}),
      });
      toast.add({
        type: "success",
        title: `Updated group ${editTarget.name}`,
      });
      await reload();
      setEditTarget(null);
      router.refresh();
    } catch (err) {
      setEditErr(plainSaveReason(err));
      void reload();
    } finally {
      editBusyRef.current = false;
      setEditBusy(false);
    }
  }

  // By name, so that the question follows the list when it is loaded again.
  const deleteTargets = deleteNames.map((name) => groupByName.get(name));
  const assigned = deleteTargets.filter(
    (g): g is AegisGroup => g !== undefined && inUse(g),
  );
  const deleteInUse = assigned.length > 0;
  const single = deleteNames.length === 1 ? deleteNames[0] : null;
  const [detail, setDetail] = useState<AegisGroupDetail | null>(null);
  useEffect(() => {
    if (!single || !deleteInUse) return;
    let gone = false;
    // Without the names the question still says how many.
    aegisApi
      .groupGet(single)
      .then((res) => {
        if (!gone) setDetail(res.group);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [single, deleteInUse]);
  const liveOperator = useMemo<OperatorContext | null>(() => {
    if (!operator) return null;
    const liveNames = new Set(groups.map((g) => g.name));
    return {
      ...operator,
      groups: operator.groups.filter((g) => liveNames.has(g)),
      panelGroups: operator.panelGroups.filter((g) => liveNames.has(g)),
    };
  }, [operator, groups]);
  const deleteLockout = groupsLockout(liveOperator, deleteNames);

  async function confirmDelete() {
    if (deleteNames.length === 0) return;
    await bulk.run("delete-groups", async () => {
      const failed: string[] = [];
      let firstError: unknown = null;
      for (const [at, name] of deleteNames.entries()) {
        const group = deleteTargets[at];
        try {
          await aegisApi.groupDelete(name, group ? inUse(group) : false);
        } catch (err) {
          failed.push(name);
          firstError ??= err;
        }
      }
      await reload();
      const removed = deleteNames.length - failed.length;
      if (removed === 0) {
        throw isConflict(firstError)
          ? new Error("It is in use now. Look again before deleting it.")
          : plainThrow(firstError);
      }
      if (failed.length > 0) {
        selection.set(failed);
        toast.add({
          type: "error",
          title: `Deleted ${plural(removed, "group")}, but not ${failed.join(", ")}`,
          description: isConflict(firstError)
            ? failed.length === 1
              ? "It is in use now."
              : "They are in use now."
            : plainReason(firstError),
        });
      } else {
        for (const name of deleteNames) {
          if (selection.isSelected(name)) selection.toggle(name, false);
        }
        toast.add({
          type: "success",
          title: single
            ? `Deleted group ${single}`
            : `Deleted ${plural(removed, "group")}`,
        });
      }
      router.refresh();
    });
  }

  return (
    <>
      <PageHeader
        title="Groups"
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
              New group
            </Button>
          </div>
        }
      />

      <DataTable
        urlState
        data={filtered}
        columns={columns}
        getRowId={(g) => g.name}
        filterKey={JSON.stringify([query, usageFilters])}
        onRowOpen={setMembers}
        rowLabel={(g) => `Show members of ${g.name}`}
        filters={filterBar}
        steady={false}
        showPageSize={filtered.length > 20}
        mobileRow={(g) => (
          <PhoneRow
            mono
            name={g.name}
            facts={[
              ...(defaultTags(g).length > 0
                ? [`Default for ${defaultTags(g).join(", ").toLowerCase()}`]
                : []),
              plural(g.user_count, "user"),
              plural(g.project_count, "project"),
              ...(g.description ? [g.description] : []),
            ]}
            menu={rowMenu(g)}
          />
        )}
        rowEvents={(g) =>
          rowMenuOpeners((open) => setMenuOpenName(open ? g.name : null))
        }
        selection={selection}
        selectionMode="toggle"
        selectionNoun={{ one: "group", other: "groups" }}
        selectLabel={(g) => `Select group ${g.name}`}
        bulkBusy={bulk.busy !== null}
        bulkActions={(ids) => (
          <BulkButton
            destructive
            busy={bulk.busy === "delete-groups"}
            icon={<Trash2Icon aria-hidden />}
            onClick={() => {
              const chosen = ids.filter((id) => groupByName.has(id));
              if (chosen.length > 0) setDeleteNames(chosen);
            }}
          >
            Delete
          </BulkButton>
        )}
        empty={
          activeFilters > 0 ? (
            <NoMatches what="groups" />
          ) : (
            <EmptyState
              icon={LayersIcon}
              title="No groups yet"
              description="Create a group first, then assign it to users and protected projects."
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
          setNewName("");
          setNewDesc("");
          setNewDefaults(NO_DEFAULTS);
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
              <DialogTitle>New group</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <DialogError message={createErr} />
              <Field data-invalid={Boolean(nameErr) || undefined}>
                <FieldLabel htmlFor="new-group-name">Name</FieldLabel>
                <Input
                  id="new-group-name"
                  aria-invalid={Boolean(nameErr) || undefined}
                  aria-describedby={
                    nameErr ? "new-group-name-error" : undefined
                  }
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    setCreateErr(null);
                    setNameErr(null);
                  }}
                />
                {nameErr ? (
                  <FieldError id="new-group-name-error">{nameErr}</FieldError>
                ) : (
                  <FieldDescription>
                    Small letters, digits, dots, hyphens and underscores.
                  </FieldDescription>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="new-group-desc" optional>
                  Description
                </FieldLabel>
                <Input
                  id="new-group-desc"
                  value={newDesc}
                  maxLength={200}
                  onChange={(e) => {
                    setNewDesc(e.target.value);
                    setCreateErr(null);
                  }}
                />
              </Field>
              <DefaultSwitches
                id="new-group"
                value={newDefaults}
                onChange={setNewDefaults}
              />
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
                Create group
              </ActionButton>
            </DialogFooter>
          </form>
          <LeaveGuardDialog guard={createGuard} changes={createChanges} />
        </DialogContent>
      </Dialog>

      <Dialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open && editBusy) return;
          editGuard.onOpenChange(open);
        }}
      >
        <DialogContent>
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              void handleEdit();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                Edit group {editTarget ? editTarget.name : ""}
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <DialogError message={editErr} />
              <Field>
                <FieldLabel htmlFor="edit-group-desc" optional>
                  Description
                </FieldLabel>
                <Input
                  id="edit-group-desc"
                  value={editDesc}
                  maxLength={200}
                  onChange={(e) => {
                    setEditDesc(e.target.value);
                    setEditErr(null);
                  }}
                />
              </Field>
              <DefaultSwitches
                id="edit-group"
                value={editDefaults}
                onChange={(next) => {
                  setEditDefaults(next);
                  setEditErr(null);
                }}
              />
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editBusy}
                onClick={editGuard.close}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={editBusy}>
                Save
              </ActionButton>
            </DialogFooter>
          </form>
          <LeaveGuardDialog guard={editGuard} changes={editChanges} />
        </DialogContent>
      </Dialog>

      <GroupMembersDialog group={members} onClose={() => setMembers(null)} />

      <ConfirmDialog
        open={deleteNames.length > 0}
        onOpenChange={(open) => {
          if (!open) setDeleteNames([]);
        }}
        typeToConfirm={
          deleteInUse || deleteLockout.length > 0
            ? (single ?? "delete")
            : undefined
        }
        title={
          single
            ? `Delete group ${single}?`
            : `Delete ${plural(deleteNames.length, "group")}?`
        }
        description={
          <LockoutNote reasons={deleteLockout}>
            {single
              ? deleteInUse
                ? usageText(
                    assigned[0],
                    detail?.name === single ? detail : null,
                  )
                : "Nobody uses it."
              : deleteInUse
                ? `In use: ${assigned
                    .map(
                      (g) =>
                        `${g.name} (${plural(g.user_count, "user")}, ${plural(g.project_count, "project")})`,
                    )
                    .join(", ")}. They will lose it at once.`
                : `Nobody uses them: ${deleteNames.join(", ")}.`}
          </LockoutNote>
        }
        action={
          single
            ? "Delete group"
            : `Delete ${plural(deleteNames.length, "group")}`
        }
        onConfirm={confirmDelete}
      />
    </>
  );
}
