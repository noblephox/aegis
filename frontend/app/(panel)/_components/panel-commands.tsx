"use client";

import { usePathname } from "next/navigation";
import { GlobeIcon, PlusIcon, UserIcon } from "lucide-react";

import { openNewHere } from "@/app/(panel)/_components/use-open-new";
import { useCommands, usePaletteSearch } from "@/hooks/use-commands";
import { aegisApi } from "@/lib/aegis-api";

const matches = (query: string, ...texts: string[]) =>
  texts.some((t) => t.toLowerCase().includes(query.trim().toLowerCase()));

/** What Cmd+K knows besides the pages: people, projects and new things. */
export function PanelCommands() {
  const path = usePathname();
  useCommands(
    [
      ["New project", "/projects/new"],
      ["New user", "/users?new=1"],
      ["New group", "/groups?new=1"],
      ["Add domain", "/domains?new=1"],
      ["Add server", "/servers?new=1"],
    ].map(([label, href]) => ({
      id: `aegis:${href}`,
      label,
      group: "Actions",
      icon: <PlusIcon />,
      // On the page itself without a step in the history.
      ...(href === `${path}?new=1`
        ? { run: () => void openNewHere() }
        : { href }),
    })),
  );
  usePaletteSearch({
    id: "users",
    name: "Users",
    icon: <UserIcon />,
    search: async (query) =>
      (await aegisApi.usersList()).users
        .filter((u) => matches(query, u.username, u.note))
        .slice(0, 8)
        .map((u) => ({
          id: u.username,
          label: u.username,
          href: `/users/${encodeURIComponent(u.username)}`,
          detail: u.enabled ? u.groups.join(", ") : "disabled",
        })),
  });
  usePaletteSearch({
    id: "projects",
    name: "Projects",
    icon: <GlobeIcon />,
    search: async (query) =>
      (await aegisApi.projectsList()).managed
        .filter((p) => matches(query, p.name, ...p.domains))
        .slice(0, 8)
        .map((p) => ({
          id: String(p.id),
          label: p.name,
          href: `/projects/${p.id}`,
          detail: p.domains[0],
        })),
  });
  return null;
}
