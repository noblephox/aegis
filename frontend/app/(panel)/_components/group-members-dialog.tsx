"use client";

import { useEffect, useState } from "react";
import { GlobeIcon, UserIcon } from "lucide-react";

import { plainReason } from "@/lib/plain-error";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { EntityChip } from "@/components/kit/entity-chip";
import { DialogError } from "@/components/kit/form-errors";
import { OverflowList } from "@/components/kit/overflow-list";
import { Tag } from "@/components/kit/tag";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { aegisApi, type AegisGroup } from "@/lib/aegis-api";
import { plural } from "@/lib/format";

type Members = {
  /** The disabled ones: "u:" and a username, "p:" and a project. */
  off: ReadonlySet<string>;
  name: string;
  users: string[];
  projects: { name: string; id: number | null }[];
};

/** Who is in a group and which projects it opens, as `aegis groups <name>`. */
export function GroupMembersDialog({
  group,
  onClose,
}: {
  group: AegisGroup | null;
  onClose: () => void;
}) {
  // Kept while the dialog closes, so it does not empty on its way out.
  const [shown, setShown] = useState(group);
  if (group && group !== shown) setShown(group);
  const name = group?.name ?? null;
  const [members, setMembers] = useState<Members | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!name) return;
    let gone = false;
    void (async () => {
      try {
        const [detail, projects, all] = await Promise.all([
          aegisApi.groupGet(name),
          aegisApi.projectsList(),
          aegisApi.usersList(),
        ]);
        if (gone) return;
        const ids = new Map(projects.managed.map((p) => [p.name, p.id]));
        const off = new Set([
          ...all.users.filter((u) => !u.enabled).map((u) => `u:${u.username}`),
          ...projects.managed
            .filter((p) => !p.enabled)
            .map((p) => `p:${p.name}`),
        ]);
        setError(null);
        setMembers({
          name,
          users: detail.group.users,
          off,
          projects: detail.group.projects.map((project) => ({
            name: project,
            id: ids.get(project) ?? null,
          })),
        });
      } catch (err) {
        if (!gone) setError(plainReason(err));
      }
    })();
    return () => {
      gone = true;
    };
  }, [name]);

  const ready = members && members.name === shown?.name ? members : null;

  return (
    <Dialog
      open={group !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (open) return;
        setMembers(null);
        setError(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Members of {shown?.name}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {error ? (
            <DialogError message={error} />
          ) : (
            <DefinitionList columns={1}>
              <Definition
                label={plural(
                  ready?.users.length ?? shown?.user_count ?? 0,
                  "user",
                )}
              >
                {ready ? (
                  <OverflowList
                    noun="users"
                    lines={4}
                    texts={ready.users}
                    empty={<None />}
                  >
                    {ready.users.map((user) => (
                      <EntityChip
                        key={user}
                        icon={UserIcon}
                        href={`/users/${encodeURIComponent(user)}`}
                        mono
                      >
                        {user}
                        {ready.off.has(`u:${user}`) ? " (disabled)" : ""}
                      </EntityChip>
                    ))}
                  </OverflowList>
                ) : (
                  <Skeleton className="h-6 w-2/3" />
                )}
              </Definition>
              <Definition
                label={plural(
                  ready?.projects.length ?? shown?.project_count ?? 0,
                  "project",
                )}
              >
                {ready ? (
                  <OverflowList
                    noun="projects"
                    lines={4}
                    texts={ready.projects.map((p) => p.name)}
                    empty={<None />}
                  >
                    {ready.projects.map(({ name, id }) =>
                      id === null ? (
                        <Tag key={name} mono>
                          {name}
                        </Tag>
                      ) : (
                        <EntityChip
                          key={name}
                          icon={GlobeIcon}
                          href={`/projects/${id}`}
                          mono
                        >
                          {name}
                          {ready.off.has(`p:${name}`) ? " (disabled)" : ""}
                        </EntityChip>
                      ),
                    )}
                  </OverflowList>
                ) : (
                  <Skeleton className="h-6 w-2/3" />
                )}
              </Definition>
            </DefinitionList>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const None = () => <span className="text-muted-foreground">None</span>;
