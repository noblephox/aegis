import type { AegisUser, CAKey } from "@/lib/aegis-api";

/** Who loses a certificate, the operator first. */
export type CertLosers = { names: string[]; self: boolean };

function losers(users: AegisUser[], operator: string | undefined): CertLosers {
  const names = users.map((u) => u.username).sort();
  const self = operator !== undefined && names.includes(operator);
  return {
    names: self ? [operator, ...names.filter((n) => n !== operator)] : names,
    self,
  };
}

/** A rotation is open: the old Root CA still works beside the new one. */
export const isRotating = (keys: CAKey[]) =>
  keys.some((k) => k.role === "retiring");

/** The user's certificate is of the old Root CA. Never outside a rotation. */
export const onOldCA = (user: AegisUser, keys: CAKey[]): boolean =>
  isRotating(keys) &&
  Boolean(user.mtls) &&
  !keys.some((k) => k.role === "active" && k.id === user.mtls?.ca_id);

/** Users whose certificate stops working when the rotation is finished. */
export function losersOnFinish(
  users: AegisUser[],
  keys: CAKey[],
  operator?: string,
): CertLosers {
  const active = new Set(
    keys.filter((k) => k.role === "active").map((k) => k.id),
  );
  return losers(
    users.filter((u) => u.mtls && !active.has(u.mtls.ca_id)),
    operator,
  );
}

/** Users whose certificate stops working at once in an emergency rotation. */
export function losersOnEmergency(
  users: AegisUser[],
  operator?: string,
): CertLosers {
  return losers(
    users.filter((u) => u.mtls),
    operator,
  );
}

/** "you (alice), bob, carol and 4 more" */
export function nameLosers({ names, self }: CertLosers, max = 8): string {
  const shown = names
    .slice(0, max)
    .map((n, i) => (self && i === 0 ? `you (${n})` : n));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length > 1
    ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`
    : (shown[0] ?? "");
}
