import { afterEach, describe, expect, it, vi } from "vitest";

import { returnHostOf, safeReturnUrl } from "@/lib/auth";
import { fromProxy, operatorFrom } from "@/lib/proxy-trust";
import { ownPath, publicOriginFrom } from "@/lib/public-origin";

afterEach(() => vi.unstubAllEnvs());

describe("where the portal sends people after sign-in", () => {
  const go = (next: string) =>
    safeReturnUrl(next, {
      fallback: "/",
      scope: ".example.com",
      avoidPathname: "/login",
      avoidOrigin: "https://auth.example.com",
    });

  it.each([
    "/",
    "/a?b=1",
    "https://app.example.com/x?y=1",
    "https://example.com/",
    "https://auth.example.com/_auth/handoff?to=https%3A%2F%2Fwiki.example.org%2F&state=s",
  ])("accepts %s", (next) => expect(go(next)).toBe(next));

  it.each([
    "",
    "//evil.net",
    "/\\evil.net",
    "/\t/evil.net",
    "\nhttps://app.example.com/",
    "https://evil.net/",
    "https://example.com.evil.net/",
    "https://evilexample.com/",
    "https://a@app.example.com/",
    "http://app.example.com/",
    "javascript:alert(1)",
    "/login",
    "/login/?next=/",
    "https://auth.example.com/login?next=/",
  ])("refuses %j", (next) => expect(go(next)).toBe("/"));

  it("names only the host of a full address", () => {
    expect(returnHostOf("https://app.example.com/x")).toBe("app.example.com");
    expect(returnHostOf("/x")).toBeFalsy();
  });
});

describe("the portal's own address", () => {
  const from = (headers: Record<string, string>) =>
    publicOriginFrom(new Headers(headers));

  it("comes from the proxy only when it is the proxy", () => {
    vi.stubEnv("PROXY_SECRET", "s");
    const sent = {
      host: "127.0.0.1:3200",
      "x-forwarded-host": "auth.example.com",
      "x-forwarded-proto": "https",
    };
    expect(from({ ...sent, "x-proxy-secret": "s" })).toBe(
      "https://auth.example.com",
    );
    expect(from({ ...sent, "x-proxy-secret": "x" })).toBe(
      "http://127.0.0.1:3200",
    );
    expect(from(sent)).toBe("http://127.0.0.1:3200");
  });

  it("is not guessed", () => {
    for (const host of ["a b", "a/b", "a@b", "a?b", ""])
      expect(from({ host })).toBeNull();
  });

  it("is left out of addresses on it, and of no others", () => {
    const own = "https://auth.example.com";
    expect(ownPath(`${own}/_auth/handoff?a=1`, own)).toBe("/_auth/handoff?a=1");
    for (const other of [
      "https://auth.example.com.evil.net/x",
      "https://app.example.com/x",
      "/x",
    ])
      expect(ownPath(other, own)).toBe(other);
    expect(ownPath("https://a.b/x", null)).toBe("https://a.b/x");
  });
});

describe("who is signed in", () => {
  const headers = (secret?: string) =>
    new Headers({
      "x-forwarded-user": "alice",
      ...(secret === undefined ? {} : { "x-proxy-secret": secret }),
    });

  it("is believed only with the proxy's secret", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_MODE", "proxy");
    vi.stubEnv("PROXY_SECRET", "s");
    expect(operatorFrom(headers("s"))).toBe("alice");
    for (const wrong of [undefined, "", "x", "ss"])
      expect(operatorFrom(headers(wrong))).toBeNull();
  });

  it("is nobody in production without a secret", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_MODE", "proxy");
    vi.stubEnv("PROXY_SECRET", "");
    expect(fromProxy(headers())).toBe(false);
    expect(operatorFrom(headers())).toBeNull();
  });
});
