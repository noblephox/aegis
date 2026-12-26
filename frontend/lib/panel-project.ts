import {
  projectLockout,
  type OperatorContext,
  type ProjectDraft,
} from "@/lib/lockout";

/** The panel's own project, as far as a change to it can cost the panel. */
export type PanelProject = ProjectDraft & {
  upstream: string;
  public_paths: readonly string[];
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
    next.auth_mode === "public" && saved.auth_mode !== "public"
      ? [
          `Everyone who can reach ${next.domain || "the panel"} can change users, projects and certificates, without signing in.`,
        ]
      : [];

  const sure =
    next.auth_mode === "public"
      ? []
      : projectLockout(op, { ...next, domain: op?.panelDomain ?? next.domain });

  const maybe: string[] = [];
  if (next.domain !== saved.domain) {
    maybe.push(
      `The panel moves to ${next.domain || "a new domain"}: this page stops working and you have to open the new address.`,
    );
  }
  if (next.upstream !== saved.upstream) {
    maybe.push(
      `Caddy looks for the panel at ${next.upstream || "a new address"}. If it does not run there, it no longer opens.`,
    );
  }
  if (next.auth_mode === "protected") {
    const paths = next.public_paths.filter(
      (p) => !saved.public_paths.includes(p),
    );
    if (paths.length > 0) {
      maybe.push(
        `Under ${paths.join(", ")} nobody is signed in any more. If the panel itself uses it, nothing loads or saves.`,
      );
    }
    if (saved.auth_mode === "public" || !op) {
      const ways = METHODS.filter(([key]) => next[key]).map(([, what]) => what);
      if (
        saved.auth_mode === "public" ||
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
