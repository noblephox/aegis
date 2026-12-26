/**
 * Would a change lock the signed-in operator out of this panel?
 *
 * The panel is itself an Aegis project (the "panel project"): Caddy serves
 * it only while it is enabled, lets a browser in only through the sign-in
 * methods the project enables, and the daemon's API then requires the
 * operator to be an enabled user in one of the project's groups. Any change
 * that breaks one of those for the operator ends their session on the next
 * request, with no way back in from the panel (only `sudo aegis` on the
 * server can undo it).
 *
 * Each check returns the reasons in plain words, or `[]` when the change is
 * safe. Pure: no fetching, so it's testable and the same on server and client.
 */

/** How the panel's proxy said this operator signed in. */
export type AuthMethod = "mtls" | "sso" | "basic" | "token";

/** The signed-in operator, as the panel sees them. `null`: nobody to protect. */
export type OperatorContext = {
  username: string;
  /** The operator's groups now (from their user record). */
  groups: readonly string[];
  /** How they signed in to this request, when the proxy said. */
  method: AuthMethod | null;
  /** The panel project's domain ("" when the panel isn't registered). */
  panelDomain: string;
  /** Groups that may use the panel (the panel project's, or the setting's). */
  panelGroups: readonly string[];
};

export function parseAuthMethod(
  raw: string | null | undefined,
): AuthMethod | null {
  const m = (raw ?? "").trim().toLowerCase();
  return m === "mtls" || m === "sso" || m === "basic" || m === "token"
    ? m
    : null;
}

/** "sudo" or "ops,sudo" → ["sudo"] / ["ops", "sudo"]. */
export function parseGroupList(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
}

const METHOD_LABEL: Record<AuthMethod, string> = {
  mtls: "mTLS client certificate",
  sso: "SSO login",
  basic: "SSO password",
  token: "API token",
};

function overlaps(a: readonly string[], b: readonly string[]) {
  return a.some((g) => b.includes(g));
}

export type ProjectDraft = {
  domain: string;
  enabled: boolean;
  auth_mode: "public" | "protected";
  mtls_enabled: boolean;
  sso_enabled: boolean;
  token_enabled: boolean;
  groups: readonly string[];
};

/** Is `domain` (the saved one) the panel's own project? */
export function isPanelProject(
  op: OperatorContext | null,
  savedDomain: string | undefined,
): boolean {
  return Boolean(
    op?.panelDomain && savedDomain && op.panelDomain === savedDomain,
  );
}

/** Saving `next` as the panel project. */
export function projectLockout(
  op: OperatorContext | null,
  next: ProjectDraft,
): string[] {
  if (!op) return [];
  const reasons: string[] = [];
  if (!next.enabled) {
    reasons.push(
      "The panel project is disabled, so Caddy stops serving this panel.",
    );
    return reasons;
  }
  if (next.domain !== op.panelDomain) {
    reasons.push(
      `The panel moves to ${next.domain || "a new domain"}; this page stops working and you have to open the new address.`,
    );
  }
  if (next.auth_mode === "public") return reasons;
  if (!overlaps(op.groups, next.groups)) {
    reasons.push(
      next.groups.length === 0
        ? "No group may use the panel any more, including yours."
        : `You (${op.username}) aren't in any of the allowed groups: ${next.groups.join(", ")}.`,
    );
  }
  if (op.method) {
    const on =
      op.method === "mtls"
        ? next.mtls_enabled
        : op.method === "sso" || op.method === "basic"
          ? next.sso_enabled
          : next.token_enabled;
    if (!on) {
      reasons.push(
        `You signed in with ${METHOD_LABEL[op.method]}, which this change turns off for the panel.`,
      );
    }
  }
  return reasons;
}

/** Deleting the panel project. */
export function deletePanelLockout(op: OperatorContext | null): string[] {
  if (!op) return [];
  return ["The panel project is deleted, so Caddy stops serving this panel."];
}

export type UserChange =
  | { kind: "disable" }
  | { kind: "delete" }
  | { kind: "groups"; groups: readonly string[] }
  | { kind: "revoke"; method: AuthMethod }
  /** Rotate the certificate or token, change the password. */
  | { kind: "replace"; method: AuthMethod };

/** A change to user `username`'s account. */
export function userLockout(
  op: OperatorContext | null,
  username: string,
  change: UserChange,
): string[] {
  if (!op || op.username !== username) return [];
  switch (change.kind) {
    case "disable":
      return [
        "You're disabling your own account: every credential stops working, this session included.",
      ];
    case "delete":
      return [
        "You're deleting your own account: every credential stops working, this session included.",
      ];
    case "groups":
      return op.panelGroups.length > 0 &&
        !overlaps(change.groups, op.panelGroups)
        ? [
            `You'd leave every group that may use the panel (${op.panelGroups.join(", ")}).`,
          ]
        : [];
    case "revoke":
    case "replace": {
      if (!op.method) return [];
      const sameCred =
        op.method === change.method ||
        (op.method === "basic" && change.method === "sso");
      return sameCred
        ? [
            `You signed in with this ${METHOD_LABEL[op.method]}; ${change.kind === "revoke" ? "revoking" : "replacing"} it ends this session.`,
          ]
        : [];
    }
  }
}

/** What to do right after replacing the credential the operator came with. */
export function nextStep(method: AuthMethod): string {
  switch (method) {
    case "mtls":
      return "Install the new certificate before closing this page.";
    case "token":
      return "Put the new token in place before closing this page.";
    default:
      return "Then sign in again with the new password.";
  }
}

/** Deleting groups `names` (their members lose them). */
export function groupsLockout(
  op: OperatorContext | null,
  names: readonly string[],
): string[] {
  if (!op || op.panelGroups.length === 0) return [];
  const kept = op.groups.filter((g) => !names.includes(g));
  return overlaps(op.groups, op.panelGroups) && !overlaps(kept, op.panelGroups)
    ? [
        `You'd lose the last group that lets you use the panel (${op.panelGroups
          .filter((g) => names.includes(g))
          .join(", ")}).`,
      ]
    : [];
}
