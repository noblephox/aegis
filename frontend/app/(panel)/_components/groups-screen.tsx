"use client";

import { useMemo, useState } from "react";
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
  const [groups, setGroups] = useState(initial);
  const [query, setQuery] = useState("");
  const [usageFilter, setUsageFilter] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);

  const [editTarget, setEditTarget] = useState<AegisGroup | null>(null);
  const [editDesc, setEditDesc] = useState("");

  const [deleteTargets, setDeleteTargets] = useState<AegisGroup[]>([]);
  const [menuOpenName, setMenuOpenName] = useState<string | null>(null);
  const bulk = useBulkRunner();

  async function refresh() {
    const data = await aegisApi.groupsList();
    setGroups(data.groups);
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
    setCreateErr(null);
    try {
      const res = await aegisApi.groupCreate({
        name: newName.trim(),
        description: newDesc.trim(),
      });
      toast.add({
        type: "success",
        title: `Created group ${res.group.name}`,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      await refresh();
    } catch (err) {
      setCreateErr(
        err instanceof Error ? err.message : "Could not create group.",
      );
    }
  }

  async function handleEdit() {
    if (!editTarget) return;
    try {
      await aegisApi.groupUpdate(editTarget.name, {
        description: editDesc.trim(),
      });
      toast.add({
        type: "success",
        title: `Updated group ${editTarget.name}`,
      });
      setEditTarget(null);
      await refresh();
    } catch (err) {
      toast.add({
        type: "error",
        title: err instanceof Error ? err.message : "Could not update group.",
      });
    }
  }

  const assignedTargets = deleteTargets.filter(
    (g) => g.user_count > 0 || g.project_count > 0,
  );
  const deleteInUse = assignedTargets.length > 0;
  const deleteLockout = groupsLockout(
    operator,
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
      const failed: string[] = [];
      let removed = 0;
      for (const g of targets) {
        const force = g.user_count > 0 || g.project_count > 0;
        try {
          await aegisApi.groupDelete(g.name, force);
          removed++;
        } catch {
          failed.push(g.name);
        }
      }
      setDeleteTargets([]);
      if (failed.length > 0) {
        selection.set(failed);
        toast.add({
          type: "error",
          title: `Deleted ${removed} group(s); ${failed.length} failed (${failed.join(", ")}).`,
        });
      } else {
        selection.clear();
        toast.add({
          type: "success",
          title:
            removed === 1
              ? `Deleted group ${targets[0].name}`
              : `Deleted ${removed} groups`,
        });
      }
      await refresh();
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
            <Button onClick={() => setCreateOpen(true)}>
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

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New group</DialogTitle>
            <DialogDescription>
              Groups are shared across users and protected projects.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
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
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <ActionButton onAction={handleCreate}>Create group</ActionButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Edit group {editTarget ? editTarget.name : ""}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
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
            <Button variant="outline" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <ActionButton onAction={handleEdit}>Save</ActionButton>
          </DialogFooter>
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
