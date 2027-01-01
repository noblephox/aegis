import type { AegisDomain, DomainsResponse, UsedName } from "@/lib/aegis-api";

/** Every name in use, under a domain here or not. */
export const usedNames = (list: DomainsResponse): UsedName[] => [
  ...list.domains.flatMap((d) => d.hosts),
  ...list.other_hosts,
];

/** Visitors of this name do not get to this server. */
export const leadsAway = (h: UsedName) =>
  h.state === "missing" || h.state === "wrong" || h.state === "failed";

/**
 * What there is to say about it beyond its state. The record to make is the
 * same for every name, so the page says it once.
 */
export function nameAdvice(h: UsedName): string {
  return (h.detail ?? "").replace(/\s*Make this DNS record: .*$/, "");
}

export const domainHref = (name: string) =>
  `/domains/${encodeURIComponent(name)}`;

/** The page that says more about the DNS of a name. */
export function nameHref(list: DomainsResponse, host: string): string {
  const domain = list.domains.find((d) => d.hosts.some((h) => h.host === host));
  return domain ? domainHref(domain.name) : "/domains";
}

export type DomainState =
  | "ok"
  | "unused"
  | "new"
  | "refused"
  | "readonly"
  | "pending"
  | "lost"
  | "partly"
  | "certificate"
  | "unknown";

/** It is to come through Cloudflare, and does not. */
export const certificateFails = (d: AegisDomain) =>
  d.certificates === "cloudflare" && d.certificate?.state === "failed";

/** The one thing to say about a domain: the worst that is so. */
export function domainState(d: AegisDomain): DomainState {
  const token = d.cloudflare?.state;
  if (token === "refused" || token === "readonly" || token === "pending")
    return token;
  const served = d.hosts.filter((h) => h.state !== "off");
  const away = served.filter(leadsAway).length;
  if (away > 0) return away === served.length ? "lost" : "partly";
  if (certificateFails(d)) return "certificate";
  if (token === "unknown") return "unknown";
  if (served.length === 0) return "unused";
  if (served.some((h) => h.state === "new")) return "new";
  return served.some((h) => h.state === "unknown") ? "unknown" : "ok";
}

/** Who has a name. */
export const ownerOf = (h: UsedName) =>
  h.project || (h.ssh ? "SSH to servers" : "SSO portal");

/** Who has names under a domain, each once. */
export const projectsOf = (d: AegisDomain): string[] => [
  ...new Set(d.hosts.map(ownerOf)),
];
