import {
  ApiError,
  SESSION_ENDED,
  SESSION_ENDED_SAVE,
  describeError,
  errorReason,
} from "@/lib/api";

/** What Caddy itself said, out of the status line and JSON around it. */
function caddyWords(raw: string): string {
  let text = raw.trim();
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && "error" in body)
      text = String(body.error);
  } catch {
    // Already plain text.
  }
  return text
    .replace(/^(loading config|adapting config using caddyfile adapter): /i, "")
    .trim();
}

/** Why Caddy does not have the latest changes, as GET /status says it. */
export function caddyWaitReason(reason = ""): string {
  const refused = /^Caddy refuses its config: ([\s\S]*)$/.exec(reason);
  if (refused) return `Caddy refuses its config: ${caddyWords(refused[1])}`;
  return reason.startsWith("Caddy cannot be reached")
    ? "Caddy cannot be reached"
    : reason;
}

/** The API's words for the CLI and for JSON fields, as this panel names them. */
const WORDS: [RegExp, string][] = [
  [
    /public path .* would bypass auth/i,
    "This public path opens the whole site. To do that, set Who can reach it to Everyone",
  ],
  [
    /log_max_total_mb must be/i,
    "Max total size must be at least as large as the max size per file, and at most 51200 MB",
  ],
  [
    /must enable at least one auth method/i,
    "Turn on at least one sign-in method",
  ],
  [
    /"([^"]+)" is under none of the domains here/i,
    "Add the domain of $1 under Domains first",
  ],
  [
    /SSO project domain "([^"]+)" must be under/i,
    "SSO works only under this server's domains. Add the domain of $1 under Domains first",
  ],
  [/connect to caddy|caddy admin socket/i, "Caddy does not answer"],
];

const signedOut = (error: unknown) =>
  error instanceof ApiError && error.status === 401;

/** One plain line for a failed action: no status codes, raw JSON or CLI options. */
export function plainReason(error: unknown): string {
  if (!(error instanceof ApiError)) return describeError(error);
  // Also with a certificate, where the kit cannot know that it means this.
  if (signedOut(error)) return SESSION_ENDED;
  const text = errorReason(error, "");
  const refused = /caddy reload failed \(\d+\):\s*([\s\S]*)$/i.exec(text);
  if (refused)
    return `Caddy refused this, so nothing was changed: ${caddyWords(refused[1])}`;
  const known = WORDS.find(([match]) => match.test(text));
  const plain = known
    ? known[1].replace("$1", known[0].exec(text)?.[1] ?? "")
    : text;
  // A name stays as it is: "wiki.example.com is already registered".
  if (/^\S+\.\S/.test(plain)) return plain;
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** The same for a form that keeps what was typed. */
export const plainSaveReason = (error: unknown): string =>
  signedOut(error) ? SESSION_ENDED_SAVE : plainReason(error);

/** The same for a `ConfirmDialog`, which shows the message of what is thrown. */
export function plainThrow(error: unknown): unknown {
  if (error instanceof ApiError && (error.outcomeUnknown || error.sessionEnded))
    return error;
  return new Error(plainReason(error));
}

/** Nobody knows whether it was done, so it must not be pressed again blindly. */
export const isUnknownOutcome = (error: unknown) =>
  error instanceof ApiError && error.outcomeUnknown;

export const isNotFound = (error: unknown) =>
  error instanceof ApiError && error.status === 404;

export const isConflict = (error: unknown) =>
  error instanceof ApiError && error.status === 409;
