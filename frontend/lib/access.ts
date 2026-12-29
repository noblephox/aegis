import type {
  AegisProject,
  AegisUser,
  UserMTLS,
  UserSSO,
  UserToken,
} from "@/lib/aegis-api";
import { isExpired } from "@/lib/expiry";

/** A project that a user's groups let in; `needs` is what they still lack. */
export type Access = { project: AegisProject; needs: string | null };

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
    .filter(
      (p) =>
        p.enabled &&
        p.auth_mode === "protected" &&
        p.groups.length > 0 &&
        (p.groups_match === "all"
          ? p.groups.every((g) => user.groups.includes(g))
          : p.groups.some((g) => user.groups.includes(g))),
    )
    .map((project) => {
      const ways = WAYS.filter(([on]) => project[on]);
      if (project.domains.length === 0)
        return { project, needs: "It has no domain" };
      const works = ways.some(([, , held]) => {
        const it = held(user);
        return it && !isExpired(endOf(it), now);
      });
      const expired = ways.flatMap(([, , held, noun]) =>
        held(user) ? noun : [],
      );
      return {
        project,
        needs: works
          ? null
          : expired.length > 0
            ? `The ${expired.join(" and the ")} ${expired.length > 1 ? "have" : "has"} expired`
            : `Needs ${ways.map(([, what]) => what).join(" or ") || "a sign-in method"}`,
      };
    })
    .sort((a, b) => Number(a.needs !== null) - Number(b.needs !== null));
}
