import { afterEach, describe, expect, it, vi } from "vitest";

import { fromProxy, operatorFrom, sameOriginWrite } from "@/lib/proxy-trust";

afterEach(() => vi.unstubAllEnvs());

describe("the panel's trust in the proxy", () => {
  const headers = (secret?: string) =>
    new Headers({
      "x-forwarded-user": "alice",
      ...(secret === undefined ? {} : { "x-proxy-secret": secret }),
    });

  it("needs its secret", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROXY_SECRET", "s");
    vi.stubEnv("AUTH_MODE", "headers");
    expect(operatorFrom(headers("s"))).toBe("alice");
    for (const wrong of [undefined, "", "x", "ss"]) {
      expect(fromProxy(headers(wrong))).toBe(false);
      expect(operatorFrom(headers(wrong))).toBeNull();
    }
  });

  it("is refused in production when no secret is set", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROXY_SECRET", "");
    vi.stubEnv("AUTH_MODE", "headers");
    expect(fromProxy(headers())).toBe(false);
  });
});

describe("changes sent by a browser", () => {
  const may = (method: string, h: Record<string, string>) =>
    sameOriginWrite(
      method,
      new Headers({
        host: "aegis.example.com",
        "x-forwarded-proto": "https",
        ...h,
      }),
    );

  it("come from the panel itself", () => {
    expect(may("POST", { "sec-fetch-site": "same-origin" })).toBe(true);
    expect(may("POST", { origin: "https://aegis.example.com" })).toBe(true);
    for (const site of ["same-site", "cross-site", "none"])
      expect(may("DELETE", { "sec-fetch-site": site })).toBe(false);
    for (const origin of [
      "https://app.example.com",
      "http://aegis.example.com",
      "https://aegis.example.com:8443",
      "null",
    ])
      expect(may("PUT", { origin })).toBe(false);
    expect(may("GET", { "sec-fetch-site": "cross-site" })).toBe(true);
  });
});
