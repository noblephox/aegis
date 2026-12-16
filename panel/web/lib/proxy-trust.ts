// No `server-only` import: node:crypto already keeps it out of client bundles,
// and the checks stay unit-testable.
import { createHash, timingSafeEqual } from "node:crypto"

import {
  AUTH_USERNAME_HEADER_RE,
  DEFAULT_OPERATOR_NAME,
} from "@/lib/ashy-meta"

export { AUTH_USERNAME_HEADER_RE, DEFAULT_OPERATOR_NAME }

/**
 * What the panel checks before it trusts a request (DESIGN.md §15).
 *
 * 1. **It came through the access proxy.** The proxy sends
 *    `X-Proxy-Secret: <PROXY_SECRET>` with every request, and the panel
 *    compares it in constant time. Without it, anything that can reach the
 *    panel's port (a local process, another container on the compose network)
 *    could spoof identity headers. In production (`NODE_ENV === "production"`),
 *    requests fail closed when `PROXY_SECRET` is unset unless
 *    `ALLOW_UNAUTHENTICATED_PROXY=1` is explicitly configured.
 * 2. **A state-changing request came from the panel's own pages** (CSRF).
 *    Browser-held credentials (cookies, client certificates, basic auth) can
 *    travel on cross-site requests, so another site could otherwise POST to
 *    `/api` as the operator. Browsers mark every request with
 *    `Sec-Fetch-Site`; anything other than `same-origin` is refused for
 *    non-GET/HEAD/OPTIONS. Older browsers without it fall back to `Origin`,
 *    which must match both the forwarded host and scheme.
 */

export const PROXY_SECRET_HEADER = "x-proxy-secret"

const warned = new Set<string>()

function warnOnce(key: string, fn: (msg: string) => void, message: string) {
  if (warned.has(key)) return
  warned.add(key)
  fn(message)
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

/**
 * True when the request carries the proxy's secret.
 *
 * Fails CLOSED in production when `PROXY_SECRET` is unset, unless
 * `ALLOW_UNAUTHENTICATED_PROXY === "1"` is explicitly set.
 */
export function fromProxy(headers: Headers): boolean {
  const secret = process.env.PROXY_SECRET
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      if (process.env.ALLOW_UNAUTHENTICATED_PROXY === "1") {
        warnOnce(
          "prod-opt-out",
          console.warn,
          "PROXY_SECRET is not set and ALLOW_UNAUTHENTICATED_PROXY=1: the panel trusts any client that reaches its port."
        )
        return true
      }
      warnOnce(
        "prod-closed",
        console.error,
        "PROXY_SECRET is not set in production: refusing requests. Set PROXY_SECRET or ALLOW_UNAUTHENTICATED_PROXY=1 to opt out."
      )
      return false
    }
    if (process.env.NODE_ENV === "development") {
      warnOnce(
        "dev",
        console.warn,
        "PROXY_SECRET is not set: trusting requests without a proxy secret in development."
      )
    }
    return true
  }
  const sent = headers.get(PROXY_SECRET_HEADER)
  if (!sent) return false
  // Hash both sides so the comparison is constant-time whatever the lengths.
  return timingSafeEqual(digest(sent), digest(secret))
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const HTTP_PROTOCOLS = new Set(["http:", "https:"])

function normalizeProtocol(raw: string): string | null {
  const proto = raw.trim().toLowerCase()
  if (!proto) return null
  const normalized = proto.endsWith(":") ? proto : `${proto}:`
  return HTTP_PROTOCOLS.has(normalized) ? normalized : null
}

/**
 * True when a state-changing request came from the panel's own origin.
 * Pass `requestUrl` when available so the `Origin` fallback can verify the
 * scheme even when `X-Forwarded-Proto` is absent.
 */
export function sameOriginWrite(
  method: string,
  headers: Headers,
  requestUrl?: string | URL
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true
  const site = headers.get("sec-fetch-site")
  if (site) return site === "same-origin"
  const origin = headers.get("origin")
  // No Sec-Fetch-Site and no Origin: not a browser's cross-site request
  // (browsers send Origin on every cross-site POST). Non-browser clients proceed.
  if (!origin) return true

  const host = headers.get("x-forwarded-host") ?? headers.get("host")
  if (!host) return false
  const expectedHost = host.split(",")[0].trim().toLowerCase()
  if (!expectedHost) return false

  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return false
  }
  if (!HTTP_PROTOCOLS.has(originUrl.protocol)) return false
  if (originUrl.host.toLowerCase() !== expectedHost) return false

  const forwardedProto = headers.get("x-forwarded-proto")
  if (forwardedProto) {
    const expectedProto = normalizeProtocol(forwardedProto.split(",")[0] ?? "")
    if (!expectedProto) return false
    return originUrl.protocol === expectedProto
  }

  if (requestUrl !== undefined) {
    try {
      const reqProto =
        typeof requestUrl === "string"
          ? new URL(requestUrl).protocol
          : requestUrl.protocol
      if (!HTTP_PROTOCOLS.has(reqProto)) return false
      return originUrl.protocol === reqProto
    } catch {
      return false
    }
  }

  return true
}

/**
 * Normalizes a username for UI display, falling back to `"Anonymous"` when
 * no auth header was provided.
 */
export function operatorName(value: string | null | undefined): string {
  const trimmed = value?.trim()
  return trimmed ? trimmed : DEFAULT_OPERATOR_NAME
}

/**
 * Reads the username from a verified auth header, or returns `null`.
 *
 * By default matches any header shaped `X-(*-)Auth-Username`
 * (`X-Auth-Username`, `X-mTLS-Auth-Username`, `X-stuff-Auth-Username`, ...).
 * Pass a literal header name to match only that specific header.
 *
 * Refuses values containing a comma (Node joins repeated headers with ", ",
 * indicating a client-supplied header was appended instead of replaced) and
 * refuses conflicting values across multiple matching headers.
 */
export function operatorFrom(
  headers: Headers,
  matcher: string | RegExp = AUTH_USERNAME_HEADER_RE
): string | null {
  if (!fromProxy(headers)) return null
  if (typeof matcher === "string") {
    const value = headers.get(matcher)?.trim()
    if (!value || value.includes(",")) return null
    return value
  }

  let matched: string | null = null
  for (const [key, raw] of headers.entries()) {
    if (!matcher.test(key)) continue
    const value = raw.trim()
    if (!value || value.includes(",")) return null
    if (matched !== null && matched !== value) return null
    matched = value
  }
  return matched
}
