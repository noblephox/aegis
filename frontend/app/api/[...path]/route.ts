import type { NextRequest } from "next/server"

import { ashyMeta } from "@/lib/ashy-meta"
import { getAuthMode } from "@/lib/auth"
import { capped } from "@/lib/body-limit"
import {
  PROXY_SECRET_HEADER,
  authMethodFrom,
  authMethodHeader,
  fromProxy,
  isIdentityHeader,
  operatorFrom,
  sameOriginWrite,
} from "@/lib/proxy-trust"

/**
 * The panel's door to its backend. The browser only ever calls same-origin
 * `/api/*`; this forwards it to `BACKEND_URL`, read at runtime from the
 * environment (not baked in at build), so one image works anywhere.
 *
 * The access proxy only needs one upstream (the panel), so the backend never
 * needs a public route, CORS or a second hostname. Set `BACKEND_TOKEN` when
 * the backend wants a bearer token; the browser never sees it, and any
 * browser-supplied `Authorization`, `Cookie`, or `X-Nonce` header is stripped
 * before forwarding. Incoming identity headers are stripped; in non-public
 * modes, a single verified identity from `operatorFrom()` is forwarded as
 * `ashyMeta.operatorHeader`, with the verified `X-Auth-Method` beside it.
 *
 * Redirects are never followed (`redirect: "manual"`), and a backend redirect
 * must not leak `BACKEND_URL` to the browser: any 3xx `Location` that points
 * at the backend is rewritten to the public `/api/...` path, and redirects to
 * other origins are dropped. Trailing slashes are preserved by default so
 * Django/DRF and other backends work out of the box; set
 * `ashyMeta.stripTrailingSlash = true` for backends that redirect them.
 *
 * A `.` or `..` segment (after decoding, so `%2e%2e` too) is refused with 400:
 * `new URL()` would resolve it and the request would leave the path it was
 * sent to. Note that Next's server already resolves plain and single-encoded
 * dot segments before routing, so what this catches is what survives that,
 * such as `%252e%252e`. Refusing the single-encoded form needs the edge proxy.
 */

export const dynamic = "force-dynamic"

// The panel's own security headers (next.config.ts) win: a backend copy of
// these would weaken or contradict them.
const ASHY_OWNED = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "strict-transport-security",
  "referrer-policy",
  "x-content-type-options",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "cross-origin-embedder-policy",
  "permissions-policy",
])

// Request bodies larger than this are refused before they are forwarded.
const MAX_BODY_BYTES = 10 * 1024 * 1024

// Hop-by-hop and per-connection headers never cross a proxy.
const DROP = new Set([
  "connection",
  "keep-alive",
  "host",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "proxy-authorization",
  "proxy-connection",
  "content-length",
  "accept-encoding",
])

// Incoming request headers never forwarded to the backend: browser cookies,
// the internal CSP nonce, incoming authorization (only BACKEND_TOKEN may
// authorize upstream), and the proxy-to-panel shared secret.
const REQUEST_DROP = new Set([
  "cookie",
  "x-nonce",
  "authorization",
  PROXY_SECRET_HEADER,
])

async function forward(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const backend = process.env.BACKEND_URL
  if (!backend) {
    return Response.json(
      { detail: "BACKEND_URL is not set for this panel." },
      { status: 503 }
    )
  }

  // Only requests that came through the access proxy (lib/proxy-trust.ts),
  // and writes only from the panel's own pages (CSRF protection).
  if (!fromProxy(request.headers)) {
    return Response.json(
      { detail: "not via the access proxy" },
      { status: 403 }
    )
  }
  if (!sameOriginWrite(request.method, request.headers, request.url)) {
    return Response.json(
      { detail: "cross-site request refused" },
      { status: 403 }
    )
  }

  const { path } = await params
  if (path.some(isDotSegment)) {
    return Response.json({ detail: "invalid path" }, { status: 400 })
  }

  const parts = [...path]
  const hasTrailingSlash =
    (parts.length > 0 && parts[parts.length - 1] === "") ||
    request.nextUrl.pathname.endsWith("/")
  while (parts.length && parts[parts.length - 1] === "") parts.pop()

  const base = backend.replace(/\/$/, "")
  const joined = parts.map(encodeURIComponent).join("/")
  const trailing =
    !ashyMeta.stripTrailingSlash && hasTrailingSlash && joined ? "/" : ""
  const target = new URL(`${base}/${joined}${trailing}`)
  target.search = request.nextUrl.search

  const headers = new Headers()
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (
      !DROP.has(lower) &&
      !REQUEST_DROP.has(lower) &&
      !isIdentityHeader(lower)
    ) {
      headers.set(key, value)
    }
  })
  if (getAuthMode() !== "public") {
    const operator = operatorFrom(request.headers)
    if (operator) {
      headers.set(ashyMeta.operatorHeader, operator)
      const method = authMethodFrom(request.headers)
      if (method) headers.set(authMethodHeader(), method)
    }
  }
  if (process.env.BACKEND_TOKEN) {
    headers.set("authorization", `Bearer ${process.env.BACKEND_TOKEN}`)
  }

  const hasBody = !["GET", "HEAD"].includes(request.method)
  const length = Number(request.headers.get("content-length") ?? 0)
  if (hasBody && length > MAX_BODY_BYTES) {
    return Response.json({ detail: "request body too large" }, { status: 413 })
  }
  // A body without Content-Length (chunked), or one longer than it said, is counted
  // as it streams and cut past the limit (the backend sees an aborted request).
  const counted =
    hasBody && request.body ? capped(request.body, MAX_BODY_BYTES) : null
  // How long the backend may take to start answering (S7): `ashyMeta.apiTimeoutMs`,
  // else 30 s. Streams (SSE) are not cut: the timer stops once response headers arrive.
  const headersTimeoutMs = ashyMeta.apiTimeoutMs ?? 30_000
  const waiting = new AbortController()
  const timer = setTimeout(() => waiting.abort(), headersTimeoutMs)
  let upstream: Response
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: counted ? counted.body : undefined,
      // Required by Node's fetch to stream a request body.
      ...(hasBody ? { duplex: "half" } : {}),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, waiting.signal]),
    } as RequestInit)
  } catch (caught) {
    if (counted?.tooLarge()) {
      return Response.json(
        { detail: "request body too large" },
        { status: 413 }
      )
    }
    const errName = caught instanceof Error ? caught.name : typeof caught
    const logPath = `/${joined}${trailing}`
    console.error("[api-proxy]", request.method, logPath, errName)
    if (waiting.signal.aborted) {
      return Response.json(
        { detail: "The backend did not answer in time." },
        { status: 504 }
      )
    }
    return Response.json(
      { detail: "The backend is unreachable." },
      { status: 502 }
    )
  } finally {
    clearTimeout(timer)
  }

  const out = new Headers()
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (
      DROP.has(lower) ||
      ASHY_OWNED.has(lower) ||
      lower === "content-encoding" ||
      lower === "set-cookie"
    )
      return
    out.set(key, value)
  })
  // Never let intermediaries or browser caches retain authenticated API data.
  out.set("cache-control", "private, no-store")
  const location = out.get("location")
  if (location) {
    const publicPath = toPublic(location, target, base)
    if (publicPath === undefined) out.delete("location")
    else out.set("location", publicPath)
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  })
}

/** `.` or `..`, percent-encoded or not, however many times. */
function isDotSegment(part: string): boolean {
  let current = part
  for (let round = 0; round < 4; round++) {
    if (current === "." || current === "..") return true
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      return false
    }
    if (decoded === current) return false
    current = decoded
  }
  return true
}

/**
 * A Location under BACKEND_URL as the browser's /api path. undefined (the
 * header is dropped): another origin, which could name an internal host, or
 * the backend's origin outside BACKEND_URL, or unparseable.
 */
function toPublic(
  location: string,
  target: URL,
  base: string
): string | undefined {
  let resolved: URL
  try {
    resolved = new URL(location, target)
  } catch {
    return undefined
  }
  const root = new URL(`${base}/`)
  if (resolved.origin !== root.origin) return undefined
  if (!`${resolved.pathname}/`.startsWith(root.pathname)) return undefined
  const rest = resolved.pathname
    .slice(root.pathname.length)
    .replace(/^\/?/, "/")
  return `/api${rest === "/" ? "" : rest}${resolved.search}${resolved.hash}`
}

export {
  forward as GET,
  forward as HEAD,
  forward as POST,
  forward as PUT,
  forward as PATCH,
  forward as DELETE,
}
