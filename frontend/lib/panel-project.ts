import type { PathRule } from "@/lib/aegis-api";
import {
  isOpen,
  projectLockout,
  type OperatorContext,
  type ProjectDraft,
} from "@/lib/lockout";

/** The panel's own project, as far as a change to it can cost the panel. */
export type PanelProject = ProjectDraft & {
  domains: readonly string[];
  /** "" is this server. */
  server: string;
  upstream: string;
  rules: readonly PathRule[];
};

export type PanelRisk = {
  title: string;
  reasons: string[];
  /** Only `sudo aegis` can undo it. */
  lockout: boolean;
};

const METHODS = [
  ["mtls_enabled", "a certificate"],
  ["sso_enabled", "an SSO password"],
  ["token_enabled", "an API token"],
] as const;

const openPaths = (p: PanelProject) =>
  p.rules.filter((r) => r.access === "anyone").map((r) => r.path);

/**
 * What saving `next` over `saved` could cost: the panel open to everyone, or
 * the operator (nobody signed in: `null`) shut out. `null` when it is safe.
 */
export function panelRisk(
  op: OperatorContext | null,
  saved: PanelProject,
  next: PanelProject,
): PanelRisk | null {
  if (!next.enabled) {
    if (!saved.enabled) return null;
    return {
      title: "This locks you out of the panel",
      reasons: [
        "The panel project is disabled, so Caddy stops serving this panel.",
      ],
      lockout: true,
    };
  }

  const opened =
    isOpen(next) && !isOpen(saved)
      ? [
          `Everyone who can reach the panel can change users, projects and certificates, without signing in.`,
        ]
      : [];

  const sure = projectLockout(op, next);

  const maybe: string[] = [];
  const gone = saved.domains.filter((d) => !next.domains.includes(d));
  if (gone.length > 0) {
    maybe.push(
      next.domains.length === 0
        ? "The panel has no domain left, so Caddy stops serving it."
        : `The panel no longer opens at ${gone.join(", ")}, only at ${next.domains.join(", ")}.`,
    );
  }
  if (next.upstream !== saved.upstream || next.server !== saved.server) {
    maybe.push(
      `Caddy looks for the panel at ${next.upstream || "a new address"}${next.server ? ` on ${next.server}` : ""}. If it does not run there, it no longer opens.`,
    );
  }
  if (!isOpen(next)) {
    const was = openPaths(saved);
    const paths = openPaths(next).filter((p) => !was.includes(p));
    if (paths.length > 0) {
      maybe.push(
        `Under ${paths.join(", ")} nobody is signed in any more. If the panel itself uses it, nothing loads or saves.`,
      );
    }
    const own = next.rules.filter(
      (r) =>
        r.access === "groups" &&
        !saved.rules.some((s) => JSON.stringify(s) === JSON.stringify(r)),
    );
    if (own.length > 0) {
      maybe.push(
        `Only some groups may open ${own.map((r) => r.path).join(", ")}. If the panel itself uses it, it stops working for the others.`,
      );
    }
    if (isOpen(saved) || !op) {
      const ways = METHODS.filter(([key]) => next[key]).map(([, what]) => what);
      if (
        isOpen(saved) ||
        METHODS.some(([key]) => saved[key] && !next[key]) ||
        saved.groups.some((g) => !next.groups.includes(g))
      ) {
        maybe.push(
          `The panel then opens only with ${ways.join(" or ") || "no method at all"}, for users in ${next.groups.join(", ") || "no group"}. Make sure that you have that.`,
        );
      }
    } else if (!op.method) {
      const off = METHODS.filter(([key]) => saved[key] && !next[key]);
      if (off.length > 0) {
        maybe.push(
          `The panel no longer opens with ${off.map(([, what]) => what).join(" or ")}.`,
        );
      }
    }
  }

  const reasons = [...opened, ...sure, ...maybe];
  if (reasons.length === 0) return null;
  return {
    title: opened.length
      ? "Anyone could manage Aegis"
      : sure.length
        ? "This locks you out of the panel"
        : "This may lock you out of the panel",
    reasons,
    lockout: sure.length > 0 || maybe.length > 0,
  };
}
