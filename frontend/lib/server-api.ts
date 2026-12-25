// No `server-only` import: next/headers and node:crypto (via lib/operator)
// already keep this out of client bundles, and backend() stays unit-testable.

import { notFound, unstable_rethrow } from "next/navigation"

import {
  ApiError,
  backendUrl,
  isTimeoutError,
  parseErrorResponse,
  type RequestOptions,
} from "@/lib/api"
import { OPERATOR_HEADER, getOperator } from "@/lib/operator"
import { ashyMeta } from "@/lib/ashy-meta"

export type ServerRequestOptions = RequestOptions & {
  /**
   * Forward the verified operator identity header (`ashyMeta.operatorHeader`)
   * from the current incoming request when available. Defaults to `true`;
   * set `false` to omit it.
   */
  forwardOperator?: boolean
}

/**
 * Fetching from the backend in Server Components and route handlers: same
 * BACKEND_URL / BACKEND_TOKEN as the /api proxy, always fresh (no cache),
 * redirects never followed (`redirect: "manual"`), and errors as `ApiError`
 * so pages can `notFound()` on a 404.
 *
 *   const item = await backend<RecordItem>(`/items/${segment(id)}`)
 *
 * It is a `Fetcher` (lib/api.ts), so `createApi(backend)` gives Server
 * Components the same typed client the browser builds over `request`.
 * `timeoutMs` overrides the default, the panel's `ashyMeta.apiTimeoutMs`
 * (30 s when unset), the same budget the /api proxy gives the browser.
 *
 * `path` must start with `/` and stays under BACKEND_URL: the URL is parsed,
 * not concatenated, so `@evil.example/x` or `/../x` can't send the token
 * elsewhere. Build paths with `segment()` for any value from input.
 *
 * When called inside a request scope with a verified operator identity, the
 * operator header is forwarded automatically unless `forwardOperator: false`
 * is passed or the caller already set the header explicitly.
 */
export async function backend<T>(
  path: string,
  options?: ServerRequestOptions
): Promise<T> {
  const {
    timeoutMs = ashyMeta.apiTimeoutMs ?? 30_000,
    forwardOperator = true,
    ...init
  } = options ?? {}
  const base = process.env.BACKEND_URL
  if (!base) throw new ApiError(503, "BACKEND_URL is not set for this panel.")

  const url = backendUrl(base, path)

  const headers = new Headers(init.headers)
  if (forwardOperator && !headers.has(OPERATOR_HEADER)) {
    try {
      const operator = await getOperator()
      if (operator) headers.set(OPERATOR_HEADER, operator)
    } catch {
      // Outside a Next.js request scope (e.g. static build or unit test).
    }
  }
  if (process.env.BACKEND_TOKEN) {
    headers.set("authorization", `Bearer ${process.env.BACKEND_TOKEN}`)
  }
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  let response: Response
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...init,
      redirect: "manual",
      headers,
      signal: init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    })
  } catch (caught) {
    throw toServerApiError(caught, init.signal)
  }

  if (!response.ok) {
    const { message, detail } = await parseErrorResponse(response)
    throw new ApiError(response.status, message, detail)
  }
  if (response.status === 204) return undefined as T
  try {
    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  } catch (caught) {
    if (caught instanceof SyntaxError) {
      throw new ApiError(502, "Unexpected non-JSON response from backend.")
    }
    throw toServerApiError(caught, init.signal)
  }
}

function toServerApiError(
  caught: unknown,
  callerSignal?: AbortSignal | null
): ApiError {
  if (caught instanceof ApiError) return caught
  if (callerSignal?.aborted) {
    return new ApiError(499, "The request was cancelled.")
  }
  if (isTimeoutError(caught)) {
    return new ApiError(504, "The backend did not answer in time.")
  }
  return new ApiError(502, "The backend is unreachable.")
}

/**
 * A server read with the time it answered, to seed `useLive` (`initial`,
 * `initialAt`): the client reads again at once when Next brings the page back
 * from its cache later, instead of showing the old seed as fresh.
 *
 *   const { data: items, at } = await withReadTime(api.items())
 *   return <ItemList initial={items} initialAt={at} />
 */
export async function withReadTime<T>(
  read: Promise<T>
): Promise<{ data: T; at: number }> {
  const data = await read
  return { data, at: Date.now() }
}

/**
 * A read the page can do without: null when it failed, and the reason in the
 * server's log. For what the frame reads in `layout.tsx` (the bell, the counts
 * in the sidebar): no error.tsx catches its own layout, so one failed count
 * would take the whole panel away. A 401 is null too: the browser asks again
 * and AshyProvider leads to the sign-in. Next's own signals (`redirect`,
 * `notFound`) go through.
 *
 *   const [notices, totals] = await Promise.all([
 *     orNull(api.notifications()),
 *     orNull(api.totals()),
 *   ])
 */
export async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (caught) {
    unstable_rethrow(caught)
    console.error("A read of the frame failed:", caught)
    return null
  }
}

/**
 * Awaits a Server Component backend read and triggers Next.js `notFound()`
 * when the backend responds with 404, rethrowing all other errors. Keeps JSX
 * outside `try/catch` (compatible with React 19's `react-hooks/error-boundaries`).
 *
 *   const item = await orNotFound(api.item(id))
 */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      notFound()
    }
    throw caught
  }
}
