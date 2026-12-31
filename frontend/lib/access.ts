import type {
  AegisProject,
  AegisUser,
  UserMTLS,
  UserSSO,
  UserToken,
} from "@/lib/aegis-api";
import { isExpired } from "@/lib/expiry";
import { groupsOf, openParts, type OpenParts } from "@/lib/path-rules";

/**
 * A project that a user's groups let in somewhere; `needs` is what they still
 * lack, `parts` how much of it they may open.
 */
export type Access = {
  project: AegisProject;
  needs: string | null;
  parts: OpenParts;
  /** The groups of theirs that let them in. */
  via: string[];
};

const WAYS = [
  ["mtls_enabled", "a certificate", (u: AegisUser) => u.mtls, "certificate"],
  ["sso_enabled", "an SSO password", (u: AegisUser) => u.sso, ""],
  ["token_enabled", "an API token", (u: AegisUser) => u.token, "API token"],
] as const;

const endOf = (held: UserMTLS | UserToken | UserSSO) =>
  "not_after" in held
    ? held.not_after
    : "expires_at" in held
      ? held.expires_at
      : null;

/** The protected projects that `user` may open, those that work first. */
export function accessOf(
  user: AegisUser,
  projects: readonly AegisProject[],
  now: string | null,
): Access[] {
  return projects
    .flatMap((project) => {
      if (!project.enabled || project.auth_mode !== "protected") return [];
      const parts = openParts(project, user.groups);
      if (!parts) return [];
      const via = groupsOf(project).filter((g) => user.groups.includes(g));
      return { project, parts, via };
    })
    .map(({ project, parts, via }) => {
      const ways = WAYS.filter(([on]) => project[on]);
      if (project.domains.length === 0)
        return { project, parts, via, needs: "It has no domain" };
      const works = ways.some(([, , held]) => {
        const it = held(user);
        return it && !isExpired(endOf(it), now);
      });
      const expired = ways.flatMap(([, , held, noun]) =>
        held(user) ? noun : [],
      );
      return {
        project,
        parts,
        via,
        needs: works
          ? null
          : expired.length > 0
            ? `The ${expired.join(" and the ")} ${expired.length > 1 ? "have" : "has"} expired`
            : `Needs ${ways.map(([, what]) => what).join(" or ") || "a sign-in method"}`,
      };
    })
    .sort((a, b) => Number(a.needs !== null) - Number(b.needs !== null));
}
