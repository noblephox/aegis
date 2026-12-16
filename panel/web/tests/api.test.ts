import { afterEach, describe, expect, it, vi } from "vitest"

const mockHeaders = vi.fn(async () => new Headers())
vi.mock("next/headers", () => ({
  headers: () => mockHeaders(),
}))

import {
  ApiError,
  fieldErrors,
  formatDetail,
  request,
  requestRaw,
} from "@/lib/api"
import { backend } from "@/lib/server-api"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  mockHeaders.mockReset()
  mockHeaders.mockImplementation(async () => new Headers())
})

function respond(body: BodyInit | null, init: ResponseInit) {
  const fetch = vi.fn(async () => new Response(body, init))
  vi.stubGlobal("fetch", fetch)
  return fetch
}

describe("formatDetail", () => {
  it("passes a plain detail through", () => {
    expect(formatDetail("record not found", "x")).toBe("record not found")
  })

  it("flattens a 422 validation array", () => {
    const detail = [
      { loc: ["body", "interval"], msg: "must be at least 60" },
      { loc: ["body", "name"], msg: "field required" },
    ]
    expect(formatDetail(detail, "x")).toBe(
      "interval: must be at least 60; name: field required"
    )
  })

  it("parses multi-backend error shapes (message, error, RFC 7807)", () => {
    expect(formatDetail({ message: "Invalid token" }, "x")).toBe(
      "Invalid token"
    )
    expect(formatDetail({ error: "rate_limited" }, "x")).toBe("rate_limited")
    expect(
      formatDetail({ error: { message: "Too many requests" } }, "x")
    ).toBe("Too many requests")
    expect(
      formatDetail(
        { title: "Conflict", detail: "Record already exists" },
        "x"
      )
    ).toBe("Conflict: Record already exists")
    expect(formatDetail({ title: "Forbidden" }, "x")).toBe("Forbidden")
  })

  it("never returns an empty message", () => {
    expect(formatDetail("", "502")).toBe("502")
    expect(formatDetail("   ", "502")).toBe("502")
    expect(formatDetail({ weird: true }, "fallback")).toBe("fallback")
  })
})

describe("request", () => {
  it("says the status when an error has no body (HTTP/2 has no status text)", async () => {
    respond(null, { status: 502, statusText: "" })
    await expect(request("/items")).rejects.toMatchObject({
      status: 502,
      message: "502",
    })
  })

  it("keeps the raw detail and maps 422s to fields", async () => {
    respond(
      JSON.stringify({ detail: [{ loc: ["body", "name"], msg: "taken" }] }),
      { status: 422 }
    )
    const error = await request("/items", {
      method: "POST",
      body: "{}",
    }).catch((caught) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(fieldErrors(error)).toEqual({ name: "taken" })
  })

  it("parses message, error, and RFC 7807 error bodies", async () => {
    respond(JSON.stringify({ message: "Quota exceeded" }), { status: 429 })
    await expect(request("/items")).rejects.toMatchObject({
      status: 429,
      message: "Quota exceeded",
    })

    respond(JSON.stringify({ error: "bad_gateway" }), { status: 502 })
    await expect(request("/items")).rejects.toMatchObject({
      status: 502,
      message: "bad_gateway",
    })

    respond(
      JSON.stringify({ title: "Not Found", detail: "Item 42 does not exist" }),
      { status: 404 }
    )
    await expect(request("/items/42")).rejects.toMatchObject({
      status: 404,
      message: "Not Found: Item 42 does not exist",
    })
  })

  it("turns a non-JSON success into an ApiError", async () => {
    respond("<html>proxy page</html>", { status: 200 })
    await expect(request("/items")).rejects.toBeInstanceOf(ApiError)
  })

  it("returns undefined for 204 and empty bodies", async () => {
    respond(null, { status: 204 })
    await expect(request("/items/x/run")).resolves.toBeUndefined()
  })

  it("sets JSON only for string bodies", async () => {
    const fetch = respond("{}", { status: 200 })
    await request("/a", { method: "POST", body: "{}" })
    await request("/b", { method: "POST", body: new FormData() })
    const calls = fetch.mock.calls as unknown as [string, RequestInit][]
    expect(new Headers(calls[0][1].headers).get("content-type")).toBe(
      "application/json"
    )
    expect(new Headers(calls[1][1].headers).get("content-type")).toBeNull()
  })

  it("reports a caller abort as cancelled, not as unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("aborted", "AbortError")
      })
    )
    const controller = new AbortController()
    controller.abort()
    await expect(
      request("/items", { signal: controller.signal })
    ).rejects.toMatchObject({ status: 499 })
  })

  it("detects TimeoutError whether thrown as DOMException or Error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("timed out")
        err.name = "TimeoutError"
        throw err
      })
    )
    await expect(request("/items")).rejects.toMatchObject({ status: 408 })

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("timed out", "TimeoutError")
      })
    )
    await expect(
      request("/items", { method: "POST", body: "{}" })
    ).rejects.toMatchObject({ status: 408, outcomeUnknown: true })
  })
})

describe("requestRaw", () => {
  it("returns the raw Response for non-JSON payloads (CSV/binary/streams)", async () => {
    respond("id,name\n1,alpha\n", {
      status: 200,
      headers: { "content-type": "text/csv" },
    })
    const res = await requestRaw("/items/export.csv")
    expect(res.headers.get("content-type")).toBe("text/csv")
    expect(await res.text()).toBe("id,name\n1,alpha\n")
  })

  it("still throws ApiError on non-2xx responses", async () => {
    respond(JSON.stringify({ message: "Export disabled" }), { status: 403 })
    await expect(requestRaw("/items/export.csv")).rejects.toMatchObject({
      status: 403,
      message: "Export disabled",
    })
  })
})

describe("backend (lib/server-api)", () => {
  it("sets redirect: manual, forwards verified operator header, and parses JSON", async () => {
    vi.stubEnv("BACKEND_URL", "http://api:8000/v1")
    vi.stubEnv("BACKEND_TOKEN", "secret-token")
    vi.stubEnv("PROXY_SECRET", "proxy-sec")
    mockHeaders.mockImplementation(
      async () =>
        new Headers({
          "x-proxy-secret": "proxy-sec",
          "x-custom-auth-username": "alice",
        })
    )
    const fetch = respond(JSON.stringify({ ok: true }), { status: 200 })

    const data = await backend<{ ok: boolean }>("/items")
    expect(data).toEqual({ ok: true })
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit]
    expect(init.redirect).toBe("manual")
    const sent = new Headers(init.headers)
    expect(sent.get("authorization")).toBe("Bearer secret-token")
    expect(sent.get("x-auth-username")).toBe("alice")
  })

  it("maps TimeoutError to 504 and caller AbortError to 499", async () => {
    vi.stubEnv("BACKEND_URL", "http://api:8000/v1")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("timed out")
        err.name = "TimeoutError"
        throw err
      })
    )
    await expect(backend("/items")).rejects.toMatchObject({ status: 504 })

    const controller = new AbortController()
    controller.abort()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("aborted", "AbortError")
      })
    )
    await expect(
      backend("/items", { signal: controller.signal })
    ).rejects.toMatchObject({ status: 499 })
  })

  it("turns non-JSON backend 200 responses into ApiError(502)", async () => {
    vi.stubEnv("BACKEND_URL", "http://api:8000/v1")
    respond("<html>bad gateway</html>", { status: 200 })
    await expect(backend("/items")).rejects.toMatchObject({
      status: 502,
      message: "Unexpected non-JSON response from backend.",
    })
  })
})
