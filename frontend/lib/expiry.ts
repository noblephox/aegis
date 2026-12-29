/**
 * Expiry of credentials and certificates, shared by the Users list (credential
 * chips) and the Overview ("Needs attention"). Pure: `now` is passed in (the
 * panel's `useNow()` on the client), so both render the same on the server and
 * in the browser.
 */

/** A user's mTLS certificate or token turns `soon` this many days before it expires. */
export const CREDENTIAL_WARN_DAYS = 14;

/** The Root CA turns `soon` this many days before it expires. */
export const CA_WARN_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

export type ExpiryState = "never" | "ok" | "soon" | "expired";

function toMs(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return Date.now();
  return typeof value === "number" ? value : Date.parse(value);
}

/**
 * Whole days until `iso`, rounded down: 0 while less than a day is left,
 * negative once it has passed. `null` when there is no (valid) date, which
 * means it never expires.
 */
export function daysLeft(
  iso: string | null | undefined,
  now: string | number | null | undefined,
): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  const base = toMs(now);
  if (Number.isNaN(at) || Number.isNaN(base)) return null;
  return Math.floor((at - base) / DAY_MS);
}

/** Whether `iso` has passed (to the millisecond, not the day). */
export function isExpired(
  iso: string | null | undefined,
  now: string | number | null | undefined,
): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  const base = toMs(now);
  if (Number.isNaN(at) || Number.isNaN(base)) return false;
  return at <= base;
}

/** `never` (no date), `expired`, `soon` (within `warnDays`) or `ok`. */
export function expiryState(
  iso: string | null | undefined,
  now: string | number | null | undefined,
  warnDays: number = CREDENTIAL_WARN_DAYS,
): ExpiryState {
  const days = daysLeft(iso, now);
  if (days === null) return "never";
  if (isExpired(iso, now)) return "expired";
  return days < warnDays ? "soon" : "ok";
}

/** The status tone of an expiry state (components/kit/status-badge `Tone`). */
export function expiryTone(state: ExpiryState): "ok" | "warn" | "danger" {
  if (state === "expired") return "danger";
  if (state === "soon") return "warn";
  return "ok";
}

/** Whether the state needs someone to act: expired or expiring soon. */
export function needsRenewal(state: ExpiryState): boolean {
  return state === "expired" || state === "soon";
}

/**
 * The time left, short, for a chip: "never", "expired", "<1d", "12d",
 * "5mo", "2y".
 */
export function shortLeft(
  iso: string | null | undefined,
  now: string | number | null | undefined,
): string {
  const days = daysLeft(iso, now);
  if (days === null) return "never";
  if (isExpired(iso, now)) return "expired";
  if (days < 1) return "<1d";
  if (days < 60) return `${days}d`;
  if (days < 730) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

/**
 * The time left in a sentence: "expires within a day", "expires in 1 day",
 * "expires in 12 days", "expired less than a day ago", "expired 3 days ago", "never expires".
 */
export function expiryPhrase(
  iso: string | null | undefined,
  now: string | number | null | undefined,
): string {
  const days = daysLeft(iso, now);
  if (days === null) return "never expires";
  if (isExpired(iso, now)) {
    const ago = Math.floor((toMs(now) - Date.parse(iso as string)) / DAY_MS);
    if (ago < 1) return "expired less than a day ago";
    return `expired ${ago} ${ago === 1 ? "day" : "days"} ago`;
  }
  if (days < 1) return "expires within a day";
  return `expires in ${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * The state of a credential in a word or two: "Expired", "4 days left",
 * "Active". One without a date never expires.
 */
export function credentialLabel(
  iso: string | null | undefined,
  now: string | number | null | undefined,
): string {
  const state = expiryState(iso, now);
  if (state === "expired") return "Expired";
  if (state !== "soon") return "Active";
  const days = daysLeft(iso, now) ?? 0;
  if (days < 1) return "Under a day left";
  return `${days} ${days === 1 ? "day" : "days"} left`;
}
