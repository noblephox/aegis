// @vitest-environment node
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { GET, HEAD, POST } from "@/app/api/[...path]/route"
import { ashyMeta } from "@/lib/ashy-meta"

const params = (path: string[]) => ({ params: Promise.resolve({ path }) })

beforeEach(() => {
  vi.stubEnv("BACKEND_URL", "http://api:8000/v1")
  vi.stubEnv("PROXY_SECRET", "")
  vi.stubEnv("BACKEND_TOKEN", "")
})
afterEach(() => {
  ashyMeta.stripTrailingSlash = false
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function backendReturns(response: Response) {
  const fetch = vi.fn(async () => response)
  vi.stubGlobal("fetch", fetch)
  return fetch
}

describe("/api proxy response headers (S6, S8)", () => {
  it("keeps every Set-Cookie and drops the backend's security headers", async () => {
    const h = new Headers()
    h.append("set-cookie", "a=1")
    h.append("set-cookie", "b=2")
    h.set("content-security-policy", "default-src *")
    h.set("x-frame-options", "ALLOWALL")
    h.set("x-custom", "kept")
    backendReturns(new Response("{}", { headers: h }))
    const res = await GET(new NextRequest("http://panel/api/x"), params(["x"]))
    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2"])
    expect(res.headers.get("content-security-policy")).toBeNull()
    expect(res.headers.get("x-frame-options")).toBeNull()
    expect(res.headers.get("x-custom")).toBe("kept")
  })

  it("drops a redirect to another origin, rewrites one under BACKEND_URL", async () => {
    backendReturns(
      new Response(null, {
        status: 302,
        headers: { location: "http://internal-db:5432/x" },
      })
    )
    let res = await GET(new NextRequest("http://panel/api/x"), params(["x"]))
    expect(res.headers.get("location")).toBeNull()
    backendReturns(
      new Response(null, {
        status: 302,
        headers: { location: "http://api:8000/v1/items/7" },
      })
    )
    res = await GET(new NextRequest("http://panel/api/x"), params(["x"]))
    expect(res.headers.get("location")).toBe("/api/items/7")
  })
})

describe("/api proxy request forwarding", () => {
  it("supports HEAD requests without a body", async () => {
    const fetch = backendReturns(
      new Response(null, { status: 200, headers: { "x-total": "42" } })
    )
    const res = await HEAD(
      new NextRequest("http://panel/api/items", { method: "HEAD" }),
      params(["items"])
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("x-total")).toBe("42")
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
    expect(init.method).toBe("HEAD")
    expect(init.body).toBeUndefined()
  })

  it("preserves trailing slashes by default and strips only when configured", async () => {
    const fetch = backendReturns(new Response("{}"))
    await GET(
      new NextRequest("http://panel/api/items/"),
      params(["items", ""])
    )
    const [firstUrl] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
    expect(firstUrl.href).toBe("http://api:8000/v1/items/")

    ashyMeta.stripTrailingSlash = true
    await GET(
      new NextRequest("http://panel/api/items/"),
      params(["items", ""])
    )
    const [secondUrl] = fetch.mock.calls[1] as unknown as [URL, RequestInit]
    expect(secondUrl.href).toBe("http://api:8000/v1/items")
  })

  it("strips browser cookie, x-nonce, proxy secret, and incoming authorization", async () => {
    const fetch = backendReturns(new Response("{}"))
    const req = new NextRequest("http://panel/api/items", {
      headers: {
        cookie: "session=secret",
        "x-nonce": "csp-nonce-123",
        authorization: "Bearer forged-client-token",
        "x-proxy-secret": "edge-secret",
        "x-auth-username": "alice",
        "x-mtls-auth-username": "alice",
      },
    })
    await GET(req, params(["items"]))
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
    const forwarded = new Headers(init.headers)
    expect(forwarded.get("cookie")).toBeNull()
    expect(forwarded.get("x-nonce")).toBeNull()
    expect(forwarded.get("authorization")).toBeNull()
    expect(forwarded.get("x-proxy-secret")).toBeNull()
    expect(forwarded.get("x-auth-username")).toBe("alice")
    expect(forwarded.get("x-mtls-auth-username")).toBe("alice")
  })

  it("sets authorization only from BACKEND_TOKEN when configured", async () => {
    vi.stubEnv("BACKEND_TOKEN", "server-only-token")
    const fetch = backendReturns(new Response("{}"))
    const req = new NextRequest("http://panel/api/items", {
      headers: { authorization: "Bearer client-token" },
    })
    await GET(req, params(["items"]))
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
    const forwarded = new Headers(init.headers)
    expect(forwarded.get("authorization")).toBe("Bearer server-only-token")
  })
})

describe("/api proxy limits and error logging (S7)", () => {
  it("answers 504 and logs cleanly when the backend doesn't answer in time", async () => {
    vi.useFakeTimers()
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener("abort", () => {
              const err = new Error("aborted")
              err.name = "AbortError"
              reject(err)
            })
          )
      )
    )
    const pending = GET(
      new NextRequest("http://panel/api/slow?token=secret"),
      params(["slow"])
    )
    await vi.advanceTimersByTimeAsync(31_000)
    expect((await pending).status).toBe(504)
    expect(errorLog).toHaveBeenCalledWith(
      "[api-proxy]",
      "GET",
      "/slow",
      "AbortError"
    )
  })

  it("answers 502 and logs cleanly when the backend is unreachable", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed")
      })
    )
    const res = await GET(
      new NextRequest("http://panel/api/items"),
      params(["items"])
    )
    expect(res.status).toBe(502)
    expect(errorLog).toHaveBeenCalledWith(
      "[api-proxy]",
      "GET",
      "/items",
      "TypeError"
    )
  })

  it("refuses a body over the cap before forwarding it", async () => {
    const fetch = backendReturns(new Response("{}"))
    const req = new NextRequest("http://panel/api/upload", {
      method: "POST",
      headers: {
        "content-length": String(11 * 1024 * 1024),
        "sec-fetch-site": "same-origin",
      },
      body: "x",
    })
    expect((await POST(req, params(["upload"]))).status).toBe(413)
    expect(fetch).not.toHaveBeenCalled()
  })
})
