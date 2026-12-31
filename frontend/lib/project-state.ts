import type { AegisProject, DomainsResponse } from "@/lib/aegis-api";
import { usedNames } from "@/lib/names";
import { opensForGroups } from "@/lib/path-rules";

/**
 * Whether people can open the project, as far as its own settings and the DNS
 * say: enabled alone is not enough.
 */
export type ProjectState =
  "enabled" | "disabled" | "unserved" | "closed" | "lost";

export function projectState(
  p: AegisProject,
  names: DomainsResponse | null,
): ProjectState {
  if (!p.enabled) return "disabled";
  if (p.domains.length === 0) return "unserved";
  if (whyClosed(p)) return "closed";
  return names && noDns(p, names) ? "lost" : "enabled";
}

/**
 * No name of it is known to have a DNS record, and some are known to have
 * none. A name that is not looked up yet does not make it work.
 */
function noDns(p: AegisProject, names: DomainsResponse): boolean {
  const states = usedNames(names)
    .filter((h) => p.domains.includes(h.host))
    .map((h) => h.state);
  const nowhere = (s: string) => s === "missing" || s === "failed";
  return (
    states.some(nowhere) && states.every((s) => nowhere(s) || s === "unknown")
  );
}

/** Why nobody gets into a protected project, or null. */
export function whyClosed(p: AegisProject): string | null {
  if (p.auth_mode !== "protected" || p.rest_access === "anyone") return null;
  const noMethod = !p.mtls_enabled && !p.sso_enabled && !p.token_enabled;
  const noGroup = !opensForGroups(p);
  if (noMethod && noGroup) return "It has no group and no sign-in method";
  if (noMethod) return "It has no sign-in method";
  return noGroup ? "No group is allowed in" : null;
}
