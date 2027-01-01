"use client";

import { useState } from "react";
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { LinkButton } from "@/components/kit/link-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePoll } from "@/hooks/use-poll";
import {
  aegisApi,
  type AegisProject,
  type DomainsResponse,
  type ServersResponse,
  type UsedName,
} from "@/lib/aegis-api";
import { leadsAway, nameHref, usedNames } from "@/lib/names";
import { whyClosed } from "@/lib/project-state";

/** Links to a saved project's sites, in the page's header: one, the others in a menu. */
export function ProjectLinks({ domains }: { domains: string[] }) {
  const [first, ...rest] = domains;
  if (!first) return null;
  return (
    <>
      <Button
        variant="ghost"
        // A long name is cut, or it would send the others to a second row. Under the
        // title its text starts where the title does.
        className="max-w-full min-w-0 max-sm:-ml-2.5 group-data-[actions=below]/title-row:-ml-2.5 sm:max-w-72"
        render={
          <a
            href={`https://${first}`}
            target="_blank"
            rel="noopener noreferrer"
          />
        }
        nativeButton={false}
      >
        {/* All small letters, some below the line, and no frame round them: on the
            others' line they look too low. */}
        <span className="relative -top-px truncate">{first}</span>
        <ExternalLinkIcon aria-hidden />
      </Button>
      {rest.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" aria-label="More domains" />}
          >
            {rest.length} more
            <ChevronDownIcon aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto max-w-[calc(100vw-2rem)]">
            {rest.map((d) => (
              <DropdownMenuItem
                key={d}
                render={
                  <a
                    href={`https://${d}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                <span className="truncate">{d}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}

/** What keeps people from opening a saved project's sites. */
export function ProjectReach({
  project: p,
  names: known,
  onNames,
  initialServers,
}: {
  project: AegisProject;
  /** The domains and their DNS, as last heard. */
  names: DomainsResponse | null;
  onNames: (names: DomainsResponse) => void;
  initialServers: ServersResponse | null;
}) {
  // The version: what was just saved is looked at anew.
  const key = `${p.id}:${p.version}`;
  usePoll(
    async () => {
      const names = await aegisApi.domainsList();
      onNames(names);
      return names;
    },
    { every: 30_000, key },
  );
  const servers = usePoll(() => aegisApi.serversList(), {
    every: 15_000,
    key,
  });
  // The last answer stays while the next is on its way: nothing jumps.
  const [there, setThere] = useState(initialServers);
  if (servers.data && servers.data !== there) setThere(servers.data);
  if (!p.enabled) return null;

  const reasons: { text: string; hrefs: string[] }[] = [];
  const add = (text: string, ...hrefs: string[]) =>
    reasons.push({ text, hrefs });
  if (p.domains.length === 0)
    add("It has no domains, so Caddy does not serve it.");
  const closed = whyClosed(p);
  if (closed) add(`${closed}, so nobody gets in.`);
  const broken = "People can't open it now";
  let title = broken;
  if (known) {
    const away = usedNames(known).filter(
      (h) => p.domains.includes(h.host) && leadsAway(h),
    );
    const elsewhere = away.filter((h) => h.state === "wrong");
    const nowhere = away.filter((h) => h.state !== "wrong");
    const list = (hosts: UsedName[]) =>
      hosts.length > 3
        ? `${hosts.length} domains`
        : hosts.map((h) => h.host).join(", ");
    // Some other address may still be right, such as a proxy in front.
    if (reasons.length === 0 && away.length > 0) {
      if (away.length < p.domains.length) title = "Not every domain works";
      else if (elsewhere.length > 0) title = "People may not reach it";
    }
    if (nowhere.length > 0)
      add(
        `The DNS of ${list(nowhere)} does not lead here.`,
        ...nowhere.map((h) => nameHref(known, h.host)),
      );
    if (elsewhere.length > 0)
      add(
        `The DNS of ${list(elsewhere)} leads to another address than this server.`,
        ...elsewhere.map((h) => nameHref(known, h.host)),
      );
  }
  const server = there?.servers.find((s) => s.name === p.server);
  if (server && server.state !== "connected") {
    title = broken;
    add(`The server ${server.name} is not connected.`, "/servers");
  }
  const error = server?.projects.find((x) => x.name === p.name)?.error;
  if (error && server?.state === "connected") {
    title = broken;
    add(`The app does not answer: ${error}.`);
  }

  const places = [...new Set(reasons.flatMap((r) => r.hrefs))];

  if (reasons.length === 0) return null;
  return (
    <Alert variant="warn">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <ul className="grid gap-1">
          {reasons.map((r) => (
            <li key={r.text}>{r.text}</li>
          ))}
        </ul>
        {places.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {places.map((href) => (
              <LinkButton key={href} href={href}>
                {placeName(href)}
              </LinkButton>
            ))}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

const placeName = (href: string) =>
  href === "/servers"
    ? "Open Servers"
    : href === "/domains"
      ? "Open Domains"
      : `Open ${decodeURIComponent(href.slice("/domains/".length))}`;
