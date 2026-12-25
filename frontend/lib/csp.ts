import { NextResponse, type NextRequest } from "next/server"

import { authConnectOrigins, getAuthConfig } from "@/lib/auth"

/**
 * The Content-Security-Policy, with a fresh nonce per request
 * (docs/BUILDING_WITH_ASHY.md, "Strict CSP nonces").
 *
 * Scripts run only with this request's nonce (`'strict-dynamic'` lets the
 * scripts Next loads load their own chunks), so an injected <script> or
 * inline handler never runs. Next adds the nonce to its own scripts by
 * reading the CSP request header; the no-flash scripts gets it from
 * the root layout (`headers().get(NONCE_HEADER)`). Styles stay
 * 'unsafe-inline': the UI uses style attributes, which nonces can't cover.
 *
 * Nonces need per-request rendering. Panel layouts read cookies already, so
 * nothing changes for them.
 */
export const NONCE_HEADER = "x-nonce"

export function contentSecurityPolicy(
  nonce: string,
  dev = false,
  extraConnectSrc: readonly string[] = []
): string {
  const connectSources = ["'self'", ...extraConnectSrc].join(" ")
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectSources}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ")
}

/** For proxy.ts: a new nonce, on the request (for rendering) and the response. */
export function withCsp(request: NextRequest): NextResponse {
  const auth = getAuthConfig()
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64")
  const policy = contentSecurityPolicy(
    nonce,
    process.env.NODE_ENV === "development",
    authConnectOrigins(auth)
  )
  const headers = new Headers(request.headers)
  headers.set(NONCE_HEADER, nonce)
  headers.set("content-security-policy", policy)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set("content-security-policy", policy)
  if (auth.mode !== "public" || request.nextUrl.pathname === "/login") {
    response.headers.set("cache-control", "private, no-store")
  }
  return response
}
