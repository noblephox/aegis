"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LayersIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SignalIcon,
  Trash2Icon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { BulkButton, useBulkRunner } from "@/components/kit/bulk-bar";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { DataTable, type Columns } from "@/components/kit/data-table";
import { FilterBar, FilterField } from "@/components/kit/filter-bar";
import { PageHeader } from "@/components/kit/page-header";
import { RowMenu, rowMenuOpeners } from "@/components/kit/row-menu";
import { SearchInput } from "@/components/kit/search-input";
import { SelectField } from "@/components/kit/select-field";
import { EmptyState, NoMatches } from "@/components/kit/states";
import { Time } from "@/components/kit/time";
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
import { useRowSelection } from "@/hooks/use-row-selection";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { aegisApi, type AegisGroup } from "@/lib/aegis-api";
import { describeError } from "@/lib/api";
import { num } from "@/lib/format";
import { groupsLockout, type OperatorContext } from "@/lib/lockout";

const USAGE_OPTIONS = [
  { value: "used", label: "Assigned" },
  { value: "unused", label: "Unused" },
];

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
  const [query, setQuery] = useState("");
  const [usageFilter, setUsageFilter] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);

  const [editTarget, setEditTarget] = useState<AegisGroup | null>(null);
  const [editDesc, setEditDesc] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const editBusyRef = useRef(false);

  const [deleteTargets, setDeleteTargets] = useState<AegisGroup[]>([]);
  const [menuOpenName, setMenuOpenName] = useState<string | null>(null);
  const bulk = useBulkRunner();

  function closeCreate() {
    if (createBusy) return;
    setCreateOpen(false);
    setCreateErr(null);
  }

  async function refresh() {
    try {
      const data = await aegisApi.groupsList();
      setGroups(data.groups);
    } catch (err) {
      toast.add({ type: "error", title: describeError(err) });
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      const assigned = g.user_count > 0 || g.project_count > 0;
      if (usageFilter === "used" && !assigned) return false;
      if (usageFilter === "unused" && assigned) return false;
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        g.description.toLowerCase().includes(q)
      );
    });
  }, [groups, query, usageFilter]);

  const rowIds = useMemo(() => filtered.map((g) => g.name), [filtered]);
  const selection = useRowSelection({
    resetKey: `${query}|${usageFilter ?? ""}`,
    rowIds,
  });

  const groupByName = useMemo(
    () => new Map(groups.map((g) => [g.name, g])),
    [groups],
  );

  const activeFilters = (query.trim() ? 1 : 0) + (usageFilter ? 1 : 0);

  function resetFilters() {
    setQuery("");
    setUsageFilter(null);
  }

  const filterBar = (
    <FilterBar
      active={activeFilters}
      onClear={resetFilters}
      search={
        <SearchInput
          id="groups-search"
          aria-label="Search groups"
          value={query}
          onChange={setQuery}
          placeholder="Search groups"
        />
      }
    >
      <FilterField
        id="groups-usage"
        label="Usage"
        active={usageFilter !== null}
        onClear={() => setUsageFilter(null)}
      >
        <SelectField
          id="groups-usage"
          labelledBy="groups-usage-label"
          icon={<SignalIcon aria-hidden />}
          value={usageFilter}
          onValueChange={setUsageFilter}
          options={USAGE_OPTIONS}
        />
      </FilterField>
    </FilterBar>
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
        accessorKey: "user_count",
        header: "Users",
        cell: ({ row }) => (
          <span className="tabular-nums">{num(row.original.user_count)}</span>
        ),
      },
      {
        accessorKey: "project_count",
        header: "Projects",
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
        cell: ({ row }) => {
          const g = row.original;
          return (
            <RowMenu
              label={`Actions for group ${g.name}`}
              open={menuOpenName === g.name}
              onOpenChange={(open) => setMenuOpenName(open ? g.name : null)}
              items={[
                {
                  label: "Edit description",
                  icon: PencilIcon,
                  onSelect: () => {
                    setEditTarget(g);
                    setEditDesc(g.description);
                  },
                },
                {
                  label: "Delete",
                  icon: Trash2Icon,
                  destructive: "dialog",
                  onSelect: () => setDeleteTargets([g]),
                },
              ]}
            />
          );
        },
      },
    ],
    [menuOpenName],
  );

  async function handleCreate() {
    if (createBusyRef.current) return;
    createBusyRef.current = true;
    setCreateErr(null);
    setCreateBusy(true);
    try {
      const res = await aegisApi.groupCreate({
        name: newName.trim(),
        description: newDesc.trim(),
      });
      toast.add({
        type: "success",
        title: `Created group ${res.group.name}`,
      });
      await aegisApi
        .groupsList()
        .then((d) => setGroups(d.groups))
        .catch(() => {});
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      router.refresh();
    } catch (err) {
      setCreateErr(describeError(err));
    } finally {
      createBusyRef.current = false;
      setCreateBusy(false);
    }
  }

  async function handleEdit() {
    if (!editTarget || editBusyRef.current) return;
    editBusyRef.current = true;
    setEditBusy(true);
    try {
      await aegisApi.groupUpdate(editTarget.name, {
        description: editDesc.trim(),
      });
      toast.add({
        type: "success",
        title: `Updated group ${editTarget.name}`,
      });
      await aegisApi
        .groupsList()
        .then((d) => setGroups(d.groups))
        .catch(() => {});
      setEditTarget(null);
      router.refresh();
    } catch (err) {
      toast.add({
        type: "error",
        title: describeError(err),
      });
    } finally {
      editBusyRef.current = false;
      setEditBusy(false);
    }
  }

  const assignedTargets = deleteTargets.filter(
    (g) => g.user_count > 0 || g.project_count > 0,
  );
  const deleteInUse = assignedTargets.length > 0;
  const liveOperator = useMemo<OperatorContext | null>(() => {
    if (!operator) return null;
    const liveNames = new Set(groups.map((g) => g.name));
    return {
      ...operator,
      groups: operator.groups.filter((g) => liveNames.has(g)),
      panelGroups: operator.panelGroups.filter((g) => liveNames.has(g)),
    };
  }, [operator, groups]);
  const deleteLockout = groupsLockout(
    liveOperator,
    deleteTargets.map((g) => g.name),
  );
  const singleTarget = deleteTargets.length === 1 ? deleteTargets[0] : null;
  const totalUsersAffected = assignedTargets.reduce(
    (acc, g) => acc + g.user_count,
    0,
  );
  const totalProjectsAffected = assignedTargets.reduce(
    (acc, g) => acc + g.project_count,
    0,
  );

  async function confirmDelete() {
    if (deleteTargets.length === 0) return;
    const targets = [...deleteTargets];
    await bulk.run("delete-groups", async () => {
      if (targets.length === 1) {
        const g = targets[0];
        const force = g.user_count > 0 || g.project_count > 0;
        await aegisApi.groupDelete(g.name, force);
        setGroups((prev) => prev.filter((item) => item.name !== g.name));
        if (selection.isSelected(g.name)) {
          selection.toggle(g.name, false);
        }
        toast.add({
          type: "success",
          title: `Deleted group ${g.name}`,
        });
        await aegisApi
          .groupsList()
          .then((d) => setGroups(d.groups))
          .catch(() => {});
        router.refresh();
        return;
      }

      const failed: string[] = [];
      let firstError: unknown = null;
      let removed = 0;
      for (const g of targets) {
        const force = g.user_count > 0 || g.project_count > 0;
        try {
          await aegisApi.groupDelete(g.name, force);
          removed++;
        } catch (err) {
          failed.push(g.name);
          if (firstError === null) firstError = err;
        }
      }
      if (removed === 0 && firstError !== null) {
        throw firstError;
      }
      if (failed.length > 0) {
        selection.set(failed);
        toast.add({
          type: "error",
          title: `Deleted ${removed} group(s); ${failed.length} failed (${failed.join(", ")}).`,
          description: firstError ? describeError(firstError) : undefined,
        });
      } else {
        selection.clear();
        toast.add({
          type: "success",
          title: `Deleted ${removed} groups`,
        });
      }
      if (removed > 0) {
        const failedSet = new Set(failed);
        const removedNames = new Set(
          targets.map((g) => g.name).filter((n) => !failedSet.has(n)),
        );
        setGroups((prev) => prev.filter((g) => !removedNames.has(g.name)));
      }
      await aegisApi
        .groupsList()
        .then((d) => setGroups(d.groups))
        .catch(() => {});
      router.refresh();
    });
  }

  return (
    <>
      <PageHeader
        title="Groups"
        description="Fixed access-control groups assigned to users and protected projects."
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
              New group
            </Button>
          </div>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(g) => g.name}
        filterKey={JSON.stringify([query, usageFilter])}
        filters={filterBar}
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
              const chosen = ids
                .map((id) => groupByName.get(id))
                .filter((g): g is AegisGroup => Boolean(g));
              if (chosen.length > 0) setDeleteTargets(chosen);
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
              <DialogTitle>New group</DialogTitle>
              <DialogDescription>
                Groups are shared across users and protected projects.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              {createErr ? (
                <div
                  role="alert"
                  className="rounded-md border border-danger-edge bg-danger-bg px-3 py-2 text-sm text-danger-fg"
                >
                  {createErr}
                </div>
              ) : null}
              <Field>
                <FieldLabel htmlFor="new-group-name">Name</FieldLabel>
                <Input
                  id="new-group-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="ops"
                />
                <FieldDescription>
                  Lowercase letters, digits, hyphens, underscores, or dots.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="new-group-desc">Description</FieldLabel>
                <Input
                  id="new-group-desc"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Optional description"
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
                Create group
              </ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open && editBusy) return;
          if (!open) setEditTarget(null);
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
              <Field>
                <FieldLabel htmlFor="edit-group-desc">Description</FieldLabel>
                <Input
                  id="edit-group-desc"
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  placeholder="Optional description"
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editBusy}
                onClick={() => setEditTarget(null)}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={editBusy}>
                Save
              </ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTargets.length > 0}
        onOpenChange={(open) => {
          if (!open) setDeleteTargets([]);
        }}
        destructive
        typeToConfirm={
          deleteInUse || deleteLockout.length > 0
            ? singleTarget
              ? singleTarget.name
              : "delete"
            : undefined
        }
        title={
          singleTarget
            ? `Delete group ${singleTarget.name}?`
            : `Delete ${deleteTargets.length} groups?`
        }
        description={
          <LockoutNote reasons={deleteLockout}>
            {singleTarget
              ? deleteInUse
                ? `Group ${singleTarget.name} is assigned to ${singleTarget.user_count} user(s) and ${singleTarget.project_count} project(s). Confirming will force-remove it from all of them immediately.`
                : `Removes unused group ${singleTarget.name}.`
              : deleteInUse
                ? `${assignedTargets.length} of the ${deleteTargets.length} selected groups are still assigned (${totalUsersAffected} user assignment(s) and ${totalProjectsAffected} project assignment(s)). Confirming will force-remove them from all users and projects immediately.`
                : `Removes ${deleteTargets.length} unused groups (${deleteTargets.map((g) => g.name).join(", ")}).`}
          </LockoutNote>
        }
        action={
          deleteInUse
            ? singleTarget
              ? "Force delete group"
              : `Force delete ${deleteTargets.length} groups`
            : singleTarget
              ? "Delete group"
              : `Delete ${deleteTargets.length} groups`
        }
        onConfirm={confirmDelete}
      />
    </>
  );
}
