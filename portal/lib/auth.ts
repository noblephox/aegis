import { ApiError, isTimeoutError, parseErrorResponse } from "@/lib/api"
import { ashyMeta, type AuthMode } from "@/lib/ashy-meta"
import { plural } from "@/lib/format"

/** Default same-origin login endpoint handled by the upstream auth proxy. */
export const DEFAULT_LOGIN_ENDPOINT = "/_auth/login"
/** Default same-origin logout endpoint handled by the upstream auth proxy. */
export const DEFAULT_LOGOUT_ENDPOINT = "/_auth/logout"
/** Default login page path. */
export const DEFAULT_LOGIN_URL = "/login"
const AUTH_REQUEST_TIMEOUT_MS = 30_000

export type ResolvedAuthConfig = {
  mode: AuthMode
  loginEndpoint: string
  logoutEndpoint: string
  loginUrl: string
  scope?: string
  confirmLogout: boolean
  allowCrossOrigin: boolean
}

const VALID_AUTH_MODES = new Set<AuthMode>(["public", "headers", "proxy"])

function parseEnvBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined
  const value = raw.trim().toLowerCase()
  if (value === "1" || value === "true" || value === "yes") return true
  if (value === "0" || value === "false" || value === "no") return false
  return undefined
}

/**
 * Resolves the active authentication mode from runtime `AUTH_MODE` env,
 * falling back to `ashyMeta.auth.mode`, defaulting to `"headers"`.
 */
export function getAuthMode(): AuthMode {
  const envMode = process.env.AUTH_MODE?.trim().toLowerCase() as
    AuthMode | undefined
  if (envMode && VALID_AUTH_MODES.has(envMode)) return envMode
  return ashyMeta.auth?.mode ?? "headers"
}

/**
 * Resolves the full auth contract at runtime from environment variables with
 * `ashyMeta.auth` defaults. Safe to pass from Server Component layouts into
 * `<AshyProvider auth={auth}>` and `<OperatorBadge>`.
 */
export function getAuthConfig(): ResolvedAuthConfig {
  const mode = getAuthMode()
  const base = ashyMeta.auth
  const scope = process.env.AUTH_SCOPE?.trim() || base?.scope || undefined
  const envConfirm = parseEnvBool(process.env.AUTH_CONFIRM_LOGOUT)
  const envCrossOrigin = parseEnvBool(process.env.AUTH_ALLOW_CROSS_ORIGIN)
  return {
    mode,
    loginEndpoint:
      process.env.AUTH_LOGIN_ENDPOINT?.trim() ||
      base?.loginEndpoint ||
      DEFAULT_LOGIN_ENDPOINT,
    logoutEndpoint:
      process.env.AUTH_LOGOUT_ENDPOINT?.trim() ||
      base?.logoutEndpoint ||
      DEFAULT_LOGOUT_ENDPOINT,
    loginUrl: safeLoginUrl(
      process.env.AUTH_LOGIN_URL?.trim() || base?.loginUrl || DEFAULT_LOGIN_URL
    ),
    scope,
    confirmLogout: envConfirm ?? base?.confirmLogout ?? Boolean(scope),
    allowCrossOrigin: envCrossOrigin ?? base?.allowCrossOrigin ?? false,
  }
}

function normalizeScopeApex(scope: string | undefined): string | null {
  if (!scope) return null
  const cleaned = scope
    .trim()
    .toLowerCase()
    .replace(/^\*\./, "")
    .replace(/^\./, "")
  if (!cleaned || !cleaned.includes(".") || /[\s/\\:?#@]/.test(cleaned)) {
    return null
  }
  return cleaned
}

function hasUnsafeUrlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true
  }
  return false
}

function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/"
}

/**
 * Validates a `?next=` return URL to prevent open redirects:
 * - Relative same-origin paths (`/items/1?tab=logs`) are allowed when they
 *   stay on the same origin and do not match `avoidPathname`.
 * - Cross-subdomain `https://` URLs are allowed ONLY when `scope` is set
 *   (e.g. `".domain.com"` or `"*.domain.com"`), carry no embedded credentials,
 *   and match the scope apex or a subdomain of it.
 * - Everything else (control characters, backslashes, protocol-relative
 *   `//evil.com`, `javascript:`, foreign hosts) falls back to `fallback`.
 */
export function safeReturnUrl(
  next: string | null | undefined,
  options?: {
    fallback?: string
    scope?: string
    avoidPathname?: string
    avoidOrigin?: string
  }
): string {
  const fallback = options?.fallback ?? "/"
  if (!next || hasUnsafeUrlChars(next)) return fallback
  const trimmed = next.trim()
  if (!trimmed) return fallback

  const avoid = options?.avoidPathname
    ? normalizePathname(options.avoidPathname)
    : null
  const avoidOrigin = options?.avoidOrigin?.toLowerCase() ?? null

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return fallback
    let parsed: URL
    try {
      parsed = new URL(trimmed, "http://kit.invalid")
    } catch {
      return fallback
    }
    if (parsed.origin !== "http://kit.invalid") return fallback
    if (avoid && normalizePathname(parsed.pathname) === avoid) return fallback
    return trimmed
  }

  const apex = normalizeScopeApex(options?.scope)
  if (!apex) return fallback

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return fallback
  }

  if (parsed.username || parsed.password) return fallback

  const isHttps = parsed.protocol === "https:"
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  if (!isHttps && !isLocalHttp) return fallback

  if (
    avoid &&
    avoidOrigin &&
    parsed.origin.toLowerCase() === avoidOrigin &&
    normalizePathname(parsed.pathname) === avoid
  ) {
    return fallback
  }

  const host = parsed.hostname.toLowerCase()
  if (host === apex || host.endsWith(`.${apex}`)) {
    return parsed.toString()
  }
  return fallback
}

/** Extracts the hostname when `target` is an absolute SSO return URL, else `null`. */
export function returnHostOf(target: string): string | null {
  if (target.startsWith("/")) return null
  try {
    return new URL(target).hostname
  } catch {
    return null
  }
}

/** True when `url` is an absolute `http(s)://` URL (e.g. a dedicated SSO portal). */
export function isAbsoluteHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

/**
 * Validates a configured login URL (relative same-origin path or `https://` /
 * local `http://` portal URL without embedded credentials), falling back to
 * `DEFAULT_LOGIN_URL` (`"/login"`). Blocks `javascript:`, `data:`, `//evil`, etc.
 */
export function safeLoginUrl(
  url: string | null | undefined,
  fallback: string = DEFAULT_LOGIN_URL
): string {
  if (!url || hasUnsafeUrlChars(url)) return fallback
  const trimmed = url.trim()
  if (!trimmed) return fallback
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return fallback
    try {
      const parsed = new URL(trimmed, "http://kit.invalid")
      if (parsed.origin !== "http://kit.invalid") return fallback
      return trimmed
    } catch {
      return fallback
    }
  }
  if (!isAbsoluteHttpUrl(trimmed)) return fallback
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return fallback
    const isHttps = parsed.protocol === "https:"
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    return isHttps || isLocalHttp ? trimmed : fallback
  } catch {
    return fallback
  }
}

/** Appends `?next=` (and optional `expired=1`) to `loginUrl` cleanly. */
export function buildLoginUrl(
  loginUrl: string,
  next: string,
  options?: { expired?: boolean }
): string {
  const params: string[] = []
  if (next) params.push(`next=${encodeURIComponent(next)}`)
  if (options?.expired && !/[?&]expired=/.test(loginUrl)) {
    params.push("expired=1")
  }
  if (params.length === 0) return loginUrl
  const sep = loginUrl.includes("?") ? "&" : "?"
  return `${loginUrl}${sep}${params.join("&")}`
}

/**
 * Where to sign in again in a second tab, while this one keeps what was typed:
 * the sign-in page in `proxy` mode; with an SSO session in `headers` mode the
 * panel's own start page, which the gateway answers with its sign-in. Null
 * where the panel knows of none. `home`: this panel's start page, absolute;
 * only a portal on another origin is told to come back to it.
 */
export function signInAgainUrl(
  auth:
    | (Pick<ResolvedAuthConfig, "mode" | "loginUrl"> & {
        method?: string | null
      })
    | undefined,
  home: string
): string | null {
  if (auth?.mode === "headers" && auth.method === "sso") return home
  if (auth?.mode !== "proxy" || !auth.loginUrl) return null
  const login = safeLoginUrl(auth.loginUrl)
  const elsewhere = new URL(login, home).origin !== new URL(home).origin
  return buildLoginUrl(login, elsewhere ? home : "", { expired: true })
}

function parseCrossOriginEndpointOrigin(endpoint: string): string | null {
  const trimmed = endpoint.trim()
  if (!trimmed || hasUnsafeUrlChars(trimmed) || !isAbsoluteHttpUrl(trimmed)) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.username || parsed.password) return null
  const isHttps = parsed.protocol === "https:"
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  if (!isHttps && !isLocalHttp) return null
  return parsed.origin
}

/** What happens after a successful sign-out (`OperatorBadge` `afterLogout`). */
export type AfterLogout = "login" | "reload"

/** How `OperatorBadge` signs this request's operator out. */
export type SignOut = {
  logoutEndpoint: string
  loginUrl?: string
  afterLogout: AfterLogout
  scope?: string
  confirmLogout: boolean
  allowCrossOrigin: boolean
}

/**
 * The sign-out wiring for `<OperatorBadge>`, or `null` when the operator has
 * nothing to sign out of (an mTLS certificate, a token, a VPN).
 *
 * - `proxy` mode: always; POST `logoutEndpoint`, then go to `loginUrl`.
 * - `headers` mode: when the proxy says the request came from an SSO session
 *   (`X-Auth-Method: sso`). Ashy doesn't need to know where the login page
 *   is: after POSTing the same-origin `logoutEndpoint` it reloads, and the
 *   proxy sends the now-anonymous browser to its login page. An explicitly
 *   configured `AUTH_LOGIN_URL` is used instead when set.
 */
export function signOutFor(
  auth: ResolvedAuthConfig,
  method: string | null
): SignOut | null {
  const base = {
    logoutEndpoint: auth.logoutEndpoint,
    scope: auth.scope,
    confirmLogout: auth.confirmLogout,
    allowCrossOrigin: auth.allowCrossOrigin,
  }
  if (auth.mode === "proxy") {
    return { ...base, loginUrl: auth.loginUrl, afterLogout: "login" }
  }
  if (auth.mode === "headers" && method === "sso") {
    const configured =
      process.env.AUTH_LOGIN_URL?.trim() || ashyMeta.auth?.loginUrl
    return configured
      ? { ...base, loginUrl: safeLoginUrl(configured), afterLogout: "login" }
      : { ...base, afterLogout: "reload" }
  }
  return null
}

/**
 * Returns the validated cross-origin origins that should be added to CSP
 * `connect-src` when `allowCrossOrigin` is explicitly enabled. Returns `[]`
 * whenever `allowCrossOrigin` is false (the default).
 */
export function authConnectOrigins(
  config: Pick<
    ResolvedAuthConfig,
    "loginEndpoint" | "logoutEndpoint" | "allowCrossOrigin"
  > = getAuthConfig()
): string[] {
  if (!config.allowCrossOrigin) return []
  const origins = new Set<string>()
  for (const endpoint of [config.loginEndpoint, config.logoutEndpoint]) {
    const origin = parseCrossOriginEndpointOrigin(endpoint)
    if (origin) origins.add(origin)
  }
  return [...origins]
}

function validateAuthEndpoint(
  endpoint: string,
  allowCrossOrigin: boolean
): { url: string; crossOrigin: boolean } {
  const trimmed = endpoint.trim()
  if (!trimmed || hasUnsafeUrlChars(trimmed)) {
    throw new ApiError(400, "Invalid authentication endpoint.")
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return { url: trimmed, crossOrigin: false }
  }
  if (isAbsoluteHttpUrl(trimmed)) {
    if (!allowCrossOrigin) {
      throw new ApiError(
        400,
        "Cross-origin authentication endpoints are disabled."
      )
    }
    if (!parseCrossOriginEndpointOrigin(trimmed)) {
      throw new ApiError(400, "Invalid cross-origin authentication endpoint.")
    }
    return { url: trimmed, crossOrigin: true }
  }
  throw new ApiError(400, "Invalid authentication endpoint.")
}

function isRedirectResponse(response: Response): boolean {
  return (
    response.type === "opaqueredirect" ||
    response.redirected ||
    (response.status >= 300 && response.status < 400)
  )
}

export type AuthRequestOptions = {
  /** Allow calling an absolute cross-origin `https://` auth endpoint (default `false`). */
  allowCrossOrigin?: boolean
  /** Request timeout in ms (default 30 000). */
  timeoutMs?: number
}

/** What a refused sign-in says under its title when the service sent no text. */
function unexplainedRefusal(status: number, retryAfterSeconds?: number) {
  if (status === 401) return ""
  if (status === 429)
    return retryAfterSeconds
      ? `Wait ${plural(retryAfterSeconds, "second")} and try again.`
      : ""
  return `The authentication service answered ${status}.`
}

/**
 * Submits credentials to the upstream auth proxy (`POST /_auth/login` by default).
 * The upstream verifies credentials and sets the `HttpOnly` session cookie.
 * A refusal throws an `ApiError` with the service's own text; without one, its
 * message is empty where the title says it all (401, 429).
 */
export async function submitLogin(
  credentials: { username: string; password: string },
  endpoint: string = DEFAULT_LOGIN_ENDPOINT,
  options?: AuthRequestOptions
): Promise<void> {
  const { url, crossOrigin } = validateAuthEndpoint(
    endpoint,
    options?.allowCrossOrigin ?? false
  )
  const timeoutMs = options?.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: crossOrigin ? "include" : "same-origin",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (caught) {
    if (isTimeoutError(caught)) {
      throw new ApiError(
        408,
        "The authentication service took too long to answer."
      )
    }
    throw new ApiError(0, "The authentication service did not answer.")
  }

  if (isRedirectResponse(response)) {
    throw new ApiError(
      502,
      "Unexpected redirect from the authentication service."
    )
  }

  if (!response.ok) {
    const { status, statusText } = response
    const { message, detail, retryAfterSeconds } =
      await parseErrorResponse(response)
    // Its fallback, the bare status line, means the service sent no text.
    const own = message !== `${status} ${statusText}`.trim()
    throw new ApiError(
      status,
      own ? message : unexplainedRefusal(status, retryAfterSeconds),
      detail,
      false,
      retryAfterSeconds
    )
  }
}

/**
 * Signs out through the upstream auth proxy (`POST /_auth/logout` by default).
 * The upstream revokes the session and clears the `HttpOnly` cookie.
 */
export async function submitLogout(
  endpoint: string = DEFAULT_LOGOUT_ENDPOINT,
  options?: AuthRequestOptions
): Promise<void> {
  const { url, crossOrigin } = validateAuthEndpoint(
    endpoint,
    options?.allowCrossOrigin ?? false
  )
  const timeoutMs = options?.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: crossOrigin ? "include" : "same-origin",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (caught) {
    if (isTimeoutError(caught)) {
      throw new ApiError(
        408,
        "The authentication service took too long to answer."
      )
    }
    throw new ApiError(0, "The authentication service did not answer.")
  }

  if (isRedirectResponse(response)) {
    throw new ApiError(
      502,
      "Unexpected redirect from the authentication service."
    )
  }

  if (!response.ok) {
    const { message, detail } = await parseErrorResponse(response)
    throw new ApiError(response.status, message, detail)
  }
}
