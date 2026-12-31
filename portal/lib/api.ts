/**
 * The browser-side fetch wrapper every panel uses to talk to its backend.
 *
 * The browser calls same-origin `/api/*`. The panel's own route handler
 * (`app/api/[...path]/route.ts`) forwards that to `BACKEND_URL`, so the
 * access proxy needs one upstream and the backend never faces the browser.
 *
 * A project builds its typed client once, over a `Fetcher`, so the browser
 * (`request`, through /api) and Server Components (`backend` in
 * lib/server-api.ts, straight to BACKEND_URL) share one surface:
 *
 *   export function createApi(fetch: Fetcher) {
 *     return {
 *       items: (q: ItemsQuery, init?: RequestOptions) =>
 *         fetch<Page<RecordItem>>(`/items${query(q)}`, init),
 *       archive: (id: string) =>
 *         fetch<void>(`/items/${segment(id)}/archive`, { method: "POST" }),
 *     }
 *   }
 *   export const api = createApi(request)           // lib/api.ts
 *   export const serverApi = createApi(backend)     // lib/server-api.ts
 */

import { plural } from "@/lib/format"
import { visibleText } from "@/lib/visible-text"

export const API_PREFIX = "/api"

// In `headers` / `public` modes a 401 is a plain ApiError. In `proxy` / SSO
// modes `<AshyProvider auth={auth}>` registers `setUnauthorizedHandler` so a
// 401 from `/api/*` redirects cleanly to the configured login URL.

/** What a typed client is built over: `request` (browser) or `backend` (server). */
export type Fetcher = <T>(path: string, init?: RequestOptions) => Promise<T>

type QueryValue =
  string | number | boolean | null | undefined | readonly (string | number)[]

/**
 * A query string from filters: empty values are left out, lists are joined
 * with commas. `query({ q: "", state: ["failed", "missed"] })` → "?state=failed%2Cmissed".
 */
export function query(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    if (Array.isArray(value)) {
      if (value.length) search.set(key, value.join(","))
      continue
    }
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ""
}

const TIMEOUT_MS = 60_000

export class ApiError extends Error {
  status: number
  /** The raw error detail from the body, for per-field errors (see fieldErrors). */
  detail: unknown
  /**
   * A write (any method but GET and HEAD) that got no answer: no connection
   * answer (0), a timeout (408) or the proxy's 504. The backend may have done
   * it. Never retry it blindly: reload and look first (ConfirmDialog refuses).
   */
  outcomeUnknown: boolean
  /**
   * A 401 where the panel knows its sign-in (`proxy` mode, an SSO session):
   * there it only ever means that the session has ended (docs/AUTH.md §4), so
   * the reader gets that sentence, not the gateway's "Authentication required."
   */
  sessionEnded = false
  /** Retry-After / retry_after_seconds parsed from 429 responses when present. */
  retryAfterSeconds?: number

  constructor(
    status: number,
    message: string,
    detail?: unknown,
    outcomeUnknown = false,
    retryAfterSeconds?: number
  ) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.detail = detail
    this.outcomeUnknown = outcomeUnknown
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/** What an operator reads when a write got no answer (ApiError.outcomeUnknown). */
export const OUTCOME_UNKNOWN =
  "No answer from the backend: this may or may not have been done. Reload and check before trying again."

/** What an operator reads when they were signed out meanwhile. */
export const SESSION_ENDED = "Your session has ended. Sign in, then try again."
/** The same for a form, whose text is still there. */
export const SESSION_ENDED_SAVE =
  "Your session has ended. Sign in again, then save."

/** Whether a shown reason is that one: `SignInAgain` then stands beside it. */
export const saysSessionEnded = (text: string) =>
  text === SESSION_ENDED || text === SESSION_ENDED_SAVE

/** Whether `error` says that the reader was signed out. */
export const isSessionEnded = (error: unknown) =>
  error instanceof ApiError &&
  error.status === 401 &&
  (error.sessionEnded || !hasOwnWords(error))

/** `error` as an outcome-unknown write: same status, OUTCOME_UNKNOWN as its text. */
function unknownOutcome(error: ApiError): ApiError {
  return new ApiError(
    error.status,
    OUTCOME_UNKNOWN,
    error.detail,
    true,
    error.retryAfterSeconds
  )
}

/** Statuses that, on a write, leave its outcome unknown. */
const NO_ANSWER = new Set([0, 408, 504])

type ValidationItem = { loc?: unknown; msg?: unknown }

function validationItems(detail: unknown): ValidationItem[] {
  return Array.isArray(detail)
    ? detail.filter(
        (item): item is ValidationItem => !!item && typeof item === "object"
      )
    : []
}

function fieldName(loc: unknown): string {
  return Array.isArray(loc)
    ? loc.filter((part) => part !== "body").join(".")
    : ""
}

/**
 * Turns a backend error payload into one readable line. Handles common shapes:
 * - plain string or `{"detail": "..."}` (FastAPI, DRF, etc.)
 * - validation arrays (`[{"loc": ["body", "interval"], "msg": "..."}]`)
 * - RFC 7807 Problem Details (`{"title": "...", "detail": "..."}` or `{"title": "..."}`)
 * - `{"message": "..."}` (Express, Rails, Spring, Go, etc.)
 * - `{"error": "..."}` or `{"error": {"message": "..."}}`
 *
 * Empty strings count as missing, so an error never renders as nothing.
 */
export function formatDetail(detail: unknown, fallback: string): string {
  if (typeof detail === "string") return detail.trim() || fallback
  if (Array.isArray(detail)) {
    const lines = validationItems(detail)
      .map(({ loc, msg }) => {
        if (typeof msg !== "string") return null
        const where = fieldName(loc)
        return where ? `${where}: ${msg}` : msg
      })
      .filter(Boolean)
    return lines.length ? lines.join("; ") : fallback
  }
  if (detail && typeof detail === "object") {
    const obj = detail as Record<string, unknown>
    const title = typeof obj.title === "string" ? obj.title.trim() : ""
    if ("detail" in obj && obj.detail !== undefined && obj.detail !== null) {
      const formatted = formatDetail(obj.detail, "")
      if (title && formatted) {
        return formatted === title ? title : `${title}: ${formatted}`
      }
      if (formatted) return formatted
    }
    if (title) return title
    if ("message" in obj && obj.message !== undefined && obj.message !== null) {
      const formatted = formatDetail(obj.message, "")
      if (formatted) return formatted
    }
    if ("error" in obj && obj.error !== undefined && obj.error !== null) {
      const formatted = formatDetail(obj.error, "")
      if (formatted) return formatted
    }
  }
  return fallback
}

/** Parses a non-2xx backend response into a readable message and raw detail. */
export async function parseErrorResponse(
  response: Response
): Promise<{ message: string; detail: unknown; retryAfterSeconds?: number }> {
  let body: unknown = undefined
  try {
    body = await response.json()
  } catch {
    // Not JSON (a proxy's HTML page, or no body at all).
  }
  // HTTP/2 has no status text, so fall back to the status code.
  const fallback =
    `${response.status} ${response.statusText}`.trim() || "The request failed."
  const message = formatDetail(body, fallback)
  const detail =
    body && typeof body === "object" && "detail" in body
      ? (body as { detail: unknown }).detail
      : body
  let retryAfterSeconds: number | undefined
  if (
    body &&
    typeof body === "object" &&
    "retry_after_seconds" in body &&
    typeof (body as { retry_after_seconds?: unknown }).retry_after_seconds ===
      "number"
  ) {
    const val = (body as { retry_after_seconds: number }).retry_after_seconds
    if (Number.isFinite(val) && val > 0) retryAfterSeconds = Math.ceil(val)
  }
  if (retryAfterSeconds === undefined) {
    const headerVal = response.headers.get("retry-after")
    if (headerVal) {
      const parsed = Number(headerVal)
      if (Number.isFinite(parsed) && parsed > 0) {
        retryAfterSeconds = Math.ceil(parsed)
      }
    }
  }
  return { message, detail, retryAfterSeconds }
}

/** True when a caught error represents a fetch / AbortSignal timeout. */
export function isTimeoutError(caught: unknown): boolean {
  return (
    (caught instanceof DOMException || caught instanceof Error) &&
    caught.name === "TimeoutError"
  )
}

/** A 422 split by where a form can show it (`fieldErrors(error, fields)`). */
export type FieldErrors<K extends string> = {
  /** One message per known field, for its `FieldError`. */
  fields: Partial<Record<K, string>>
  /**
   * Everything no field shows, one line each, for the save bar
   * (`FormBar errors`): a form-level message ("Edit conflict..."), or a
   * `loc` the form has no field for ("limits: ...").
   */
  other: string[]
}

/**
 * A 422's messages keyed by field, for showing each under its input.
 *
 * - `fieldErrors(error, ["interval", "tags"])`: what a form uses. A message
 *   lands on its field, a nested one (`tags.0`) on its first segment's field;
 *   the rest goes to `other`, so nothing the server said is dropped.
 * - `fieldErrors(error)`: every field-like `loc` by its dotted path
 *   (`.interval` → "must be at least 60"); form-level messages are not in it.
 *
 * Not a 422: no fields and nothing in `other` (the caller shows the error).
 */
export function fieldErrors(error: unknown): Record<string, string>
export function fieldErrors<K extends string>(
  error: unknown,
  fields: readonly K[]
): FieldErrors<K>
export function fieldErrors<K extends string>(
  error: unknown,
  fields?: readonly K[]
): Record<string, string> | FieldErrors<K> {
  const apiError =
    error instanceof ApiError && error.status === 422 ? error : null
  const items = apiError ? validationItems(apiError.detail) : []
  if (!fields) {
    const out: Record<string, string> = {}
    for (const { loc, msg } of items) {
      const where = fieldName(loc)
      if (where && typeof msg === "string" && !(where in out)) out[where] = msg
    }
    return out
  }
  const known = new Set<string>(fields)
  const result: FieldErrors<K> = { fields: {}, other: [] }
  if (!apiError) return result
  for (const { loc, msg } of items) {
    if (typeof msg !== "string" || !msg.trim()) continue
    const where = fieldName(loc)
    const field = known.has(where) ? where : where.split(".")[0]
    if (known.has(field) && !(field in result.fields)) {
      result.fields[field as K] = msg
    } else if (!result.other.includes(where ? `${where}: ${msg}` : msg)) {
      result.other.push(where ? `${where}: ${msg}` : msg)
    }
  }
  // A 422 whose detail is one plain message (or nothing readable).
  if (!items.length) result.other.push(apiError.message)
  return result
}

/** Path segments may contain dots, colons and slashes: encode every one. */
export const segment = (value: string) => encodeURIComponent(value)

/**
 * `timeoutMs` overrides the 60s default for calls known to run long (a
 * synchronous job the backend finishes before it answers). A timeout ends in
 * an ApiError with status 408.
 */
export type RequestOptions = RequestInit & {
  timeoutMs?: number
  /** Skip the global proxy-mode 401 redirect (used by passphrase-gated endpoints). */
  skipUnauthorizedRedirect?: boolean
}

const writeListeners = new Set<() => void>()
let unauthorizedHandler: (() => void) | null = null

/**
 * Registers the browser-side `401 Unauthorized` handler (wired by
 * `<AshyProvider auth={auth}>` in `proxy` / SSO modes to redirect to login).
 * Pass `null` to clear.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler
}

/**
 * Subscribe to successful browser-side API writes (`POST`, `PATCH`, `PUT`,
 * `DELETE`). Used by `NavTrailRecorder` to invalidate stale Router Cache
 * entries after a mutation so returning to a list shows fresh data.
 */
export function onApiWrite(listener: () => void): () => void {
  writeListeners.add(listener)
  return () => {
    writeListeners.delete(listener)
  }
}

/**
 * Like `request`, but returns the raw `Response` without parsing JSON — for
 * CSV exports, binary downloads, or streaming responses. Still applies the
 * `/api` prefix, timeout, `Content-Type: application/json` for string bodies,
 * and `ApiError` normalization on non-2xx or network failures.
 */
export async function requestRaw(
  path: string,
  options?: RequestOptions
): Promise<Response> {
  const {
    timeoutMs = TIMEOUT_MS,
    skipUnauthorizedRedirect = false,
    ...init
  } = options ?? {}
  const method = (init.method ?? "GET").toUpperCase()
  const write = method !== "GET" && method !== "HEAD"
  const headers = new Headers(init.headers)
  // JSON only for JSON: FormData and Blob bodies set their own type.
  if (typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  // The caller's signal (usePoll's abort) and the timeout both apply.
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)

  let response: Response
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      credentials: "same-origin",
      ...init,
      headers,
      signal,
    })
  } catch (caught) {
    const error = toApiError(caught, init.signal)
    throw write && NO_ANSWER.has(error.status) ? unknownOutcome(error) : error
  }

  if (!response.ok) {
    const sessionEnded =
      response.status === 401 &&
      !skipUnauthorizedRedirect &&
      unauthorizedHandler !== null
    if (sessionEnded) unauthorizedHandler?.()
    const { message, detail, retryAfterSeconds } =
      await parseErrorResponse(response)
    const error = new ApiError(
      response.status,
      message,
      detail,
      false,
      retryAfterSeconds
    )
    error.sessionEnded = sessionEnded
    throw write && NO_ANSWER.has(response.status)
      ? unknownOutcome(error)
      : error
  }

  if (write) {
    for (const listener of writeListeners) listener()
  }

  return response
}

export async function request<T>(
  path: string,
  options?: RequestOptions
): Promise<T> {
  const response = await requestRaw(path, options)
  if (response.status === 204) return undefined as T
  try {
    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  } catch (caught) {
    if (caught instanceof SyntaxError) {
      throw new ApiError(
        response.status,
        "The server sent a response that isn’t JSON."
      )
    }
    throw toApiError(caught, options?.signal)
  }
}

function toApiError(caught: unknown, callerSignal?: AbortSignal | null) {
  if (caught instanceof ApiError) return caught
  if (callerSignal?.aborted)
    return new ApiError(499, "The request was cancelled.")
  if (isTimeoutError(caught)) {
    return new ApiError(408, "The request took too long.")
  }
  return new ApiError(0, NO_CONNECTION)
}

/** BACKEND_URL + path, refusing anything that would leave BACKEND_URL. */
export function backendUrl(base: string, path: string): URL {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new ApiError(400, `invalid backend path ${JSON.stringify(path)}`)
  }
  const root = new URL(`${base.replace(/\/$/, "")}/`)
  const url = new URL(path.slice(1), root)
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) {
    throw new ApiError(400, `invalid backend path ${JSON.stringify(path)}`)
  }
  return url
}

// ── operator copy for a failure ───────────────────────────────────────────

/** What an operator reads when the request never got through (status 0). In the
 *  browser that is the way to the panel itself, not the backend: for a backend
 *  that is down the panel answers 502. */
export const NO_CONNECTION =
  "No connection to the server. Check your network, then retry."

/** What an operator reads when the backend is down or answers 5xx: the cause,
 *  since the title above it already says "Could not ...". */
export const BACKEND_DOWN =
  "The server behind this page does not answer. Try again, or check that it runs."

/**
 * One line an operator can act on, for anything a request or a render threw:
 *
 * - a write that got no answer (ApiError.outcomeUnknown): OUTCOME_UNKNOWN;
 * - an ApiError the backend answered (a 404, a 409, a 422): its own words;
 *   a 401, 403 or 429 without any: what it means, never "403 Forbidden";
 * - no connection to the panel (status 0): NO_CONNECTION;
 * - the backend unreachable, timing out or answering 5xx: BACKEND_DOWN;
 * - a Server Component's error (it carries a `digest`; in production its
 *   message is a generic one): BACKEND_DOWN, since a server render in a
 *   panel fails on its backend;
 * - anything else (a client-side bug): a plain line, not its message.
 *
 * Never a framework's own text ("Minified React error #441 ..."). Show the
 * `digest` separately, as ErrorState's `reference`.
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.outcomeUnknown) return OUTCOME_UNKNOWN
    if (error.status === 408)
      return "The server behind this page took too long to answer. Try again."
    if (error.status === 0) return NO_CONNECTION
    if (error.status >= 500) return BACKEND_DOWN
    if (isSessionEnded(error)) return SESSION_ENDED
    if (error.status === 403 && !hasOwnWords(error))
      return "You do not have permission for this. Ask an admin for access."
    if (error.status === 429 && !hasOwnWords(error))
      return `Too many requests. Wait ${
        error.retryAfterSeconds
          ? plural(error.retryAfterSeconds, "second")
          : "a moment"
      } and try again.`
    return error.message.trim() || BACKEND_DOWN
  }
  if (error instanceof Error && "digest" in error) return BACKEND_DOWN
  return "Something on this page failed. Retry, or reload the page."
}

/** False when the message is only the status line parseErrorResponse falls
 *  back to: "503 Service Unavailable", or "503" over HTTP/2. */
function hasOwnWords({ status, message }: ApiError): boolean {
  const text = message.trim()
  return text !== "" && text.split(" ")[0] !== String(status)
}

/**
 * The reason to show where the backend's own words count (ConfirmDialog,
 * usePoll): the error's message, made safe to read. An ApiError that came
 * without words gets describeError's sentence, so one outage reads the same
 * everywhere; a plain Error keeps its message, or `fallback` when it has none.
 */
export function errorReason(error: unknown, fallback: string): string {
  if (
    error instanceof ApiError &&
    (!hasOwnWords(error) || isSessionEnded(error))
  )
    return describeError(error)
  return error instanceof Error && error.message
    ? visibleText(error.message)
    : fallback
}
