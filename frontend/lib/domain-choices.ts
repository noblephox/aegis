import type { DomainsResponse } from "@/lib/aegis-api";
import { usedNames } from "@/lib/names";
import { isDomain } from "@/lib/project-check";

const under = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

/** A project's name as the first part of a domain: "My wiki" is `my-wiki`. */
export const asLabel = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 63)
    .replace(/^-+|-+$/g, "");

/** What was typed or pasted, as a name: an address becomes its host. */
const asHost = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/:?#].*$/, "");

/** The names that `typed` can mean under these domains. */
function namesFor(typed: string, domains: string[]): string[] {
  const host = asHost(typed);
  if (!host) return [];
  const whole = host.replace(/\.$/, "");
  if (domains.some((d) => under(whole, d))) return [whole];
  // "docs.exa" is on its way to docs.example.org.
  const begun = domains.flatMap((d) => {
    for (let at = host.indexOf("."); at >= 0; at = host.indexOf(".", at + 1))
      if (d.startsWith(host.slice(at + 1)))
        return [`${host.slice(0, at)}.${d}`];
    return [];
  });
  if (begun.length > 0) return begun;
  return whole.includes(".") ? [] : domains.map((d) => `${whole}.${d}`);
}

/** The domain to add for a name: "wiki.example.net" needs example.net. */
export function domainOf(typed: string): string {
  const host = asHost(typed).replace(/\.$/, "");
  if (!isDomain(host)) return "";
  const parts = host.split(".");
  return parts.length > 2 ? parts.slice(1).join(".") : host;
}

/** Why nothing is offered for what was typed, or null. */
export function whyNoChoice(typed: string, domains: string[]): string | null {
  const host = asHost(typed).replace(/\.$/, "");
  if (!host || namesFor(typed, domains).some(isDomain)) return null;
  return isDomain(host)
    ? `${host} is under none of your domains`
    : "Use letters, digits, dots and dashes";
}

/**
 * The names to offer for a project, in this order: those it `had` when the
 * list was opened, then those that `typed` can mean, or without it the
 * project's own name under each domain, each domain itself, and what was
 * `ticked` since. So a tick moves no row. Never a new name under none of the
 * domains: Aegis would refuse it.
 */
export function domainChoices({
  typed,
  domains,
  had,
  ticked = [],
  project,
}: {
  typed: string;
  domains: string[];
  had: string[];
  ticked?: string[];
  project: string;
}): string[] {
  const host = asHost(typed);
  const has = (name: string) => name.includes(host);
  const own = asLabel(project);
  const made = host
    ? namesFor(typed, domains)
    : own
      ? namesFor(own, domains)
      : [];
  return [
    ...new Set([
      ...had.filter(has),
      ...made,
      ...domains.filter(has),
      ...ticked.filter(has),
    ]),
  ].filter((name) => had.includes(name) || isDomain(name));
}

/** Who has each name in use, except project `except`. */
export function takenNames(
  list: DomainsResponse | null,
  except?: string,
): Map<string, string> {
  const hosts = list ? usedNames(list) : [];
  return new Map(
    hosts
      // SSH has a port of its own: a site may have the same name.
      .filter((h) => !h.ssh && (!h.project || h.project !== except))
      .map((h) => [h.host, h.project || "SSO portal"]),
  );
}
