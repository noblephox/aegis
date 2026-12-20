// No `server-only` import: next/headers and node:crypto already keep this out
// of client bundles, and the module stays unit-testable.

import { headers } from "next/headers"

import { ashyMeta } from "@/lib/ashy-meta"
import {
  CANONICAL_OPERATOR_HEADER,
  DEFAULT_OPERATOR_NAME,
  authMethodFrom,
  isIdentityHeader,
  operatorFrom,
  operatorName,
} from "@/lib/proxy-trust"

/**
 * The panel does no credential verification itself. Depending on `AUTH_MODE`
 * (`lib/auth.ts`, `docs/AUTH.md`):
 *
 * - `public`: no login; `getOperator()` always returns `null`.
 * - `headers`: upstream authenticates and injects `X-Forwarded-User` (or
 *   `ashyMeta.operatorHeader`; no wildcards), optionally with
 *   `X-Auth-Method` (`sso` means the operator can sign out).
 * - `proxy`: upstream handles `/_auth/login` + `/_auth/logout` cookies (single-host
 *   or scoped `*.domain.com` SSO) and injects `X-Forwarded-User` on verified requests.
 *
 * Groups are NOT checked by default — add group header parsing on demand when
 * a specific panel requires role checks.
 *
 * Headers are trusted only when `fromProxy()` succeeds (`lib/proxy-trust.ts`).
 * When no username header is provided, UI labels fall back to `"Anonymous"`
 * via `getOperatorName()` / `operatorName()`.
 */
export const OPERATOR_HEADER = ashyMeta.operatorHeader.toLowerCase()

export {
  CANONICAL_OPERATOR_HEADER,
  DEFAULT_OPERATOR_NAME,
  isIdentityHeader,
  operatorName,
}

/** Returns the verified username from headers, or `null` when absent. */
export async function getOperator(): Promise<string | null> {
  const incoming = await headers()
  return operatorFrom(incoming)
}

/**
 * How the proxy authenticated this request (`"sso"`, `"mtls"`, `"token"`, ...),
 * or `null`. Pass it to `signOutFor()` (`lib/auth.ts`) and `<AshyProvider auth>`.
 */
export async function getAuthMethod(): Promise<string | null> {
  return authMethodFrom(await headers())
}

/** Returns the verified username, or `"Anonymous"` when no header is present. */
export async function getOperatorName(): Promise<string> {
  return operatorName(await getOperator())
}
