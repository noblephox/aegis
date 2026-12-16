// No `server-only` import: next/headers and node:crypto already keep this out
// of client bundles, and the module stays unit-testable.

import { headers } from "next/headers"

import { ashyMeta } from "@/lib/ashy-meta"
import {
  AUTH_USERNAME_HEADER_RE,
  DEFAULT_OPERATOR_NAME,
  operatorFrom,
  operatorName,
} from "@/lib/proxy-trust"

/**
 * The panel does no authentication itself; it expects an upstream auth layer
 * to pass the username via a request header matching `X-(*-)Auth-Username`
 * (e.g. `X-Auth-Username`, `X-mTLS-Auth-Username`, `X-stuff-Auth-Username`),
 * or the explicit `ashyMeta.operatorHeader` name.
 *
 * Groups are NOT checked by default — add group header parsing on demand when
 * a specific panel requires role checks.
 *
 * Headers are trusted only when `fromProxy()` succeeds (`lib/proxy-trust.ts`).
 * When no username header is provided, UI labels fall back to `"Anonymous"`
 * via `getOperatorName()` / `operatorName()`.
 */
export const OPERATOR_HEADER = ashyMeta.operatorHeader.toLowerCase()

export { AUTH_USERNAME_HEADER_RE, DEFAULT_OPERATOR_NAME, operatorName }

/** Returns the verified username from headers, or `null` when absent. */
export async function getOperator(): Promise<string | null> {
  const incoming = await headers()
  return (
    operatorFrom(incoming, AUTH_USERNAME_HEADER_RE) ??
    operatorFrom(incoming, OPERATOR_HEADER)
  )
}

/** Returns the verified username, or `"Anonymous"` when no header is present. */
export async function getOperatorName(): Promise<string> {
  return operatorName(await getOperator())
}
