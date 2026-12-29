import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readThemeCookie,
  shareThemeCookies,
  themeCookieDomain,
  writeThemeCookie,
} from "@/lib/theme-cookie";

describe("themeCookieDomain", () => {
  it.each([
    ["vault.example.com", undefined, "example.com"],
    ["example.com", undefined, "example.com"],
    ["a.b.example.com", undefined, "b.example.com"],
    ["a.b.example.com", ".example.com", "example.com"],
    ["example.com", ".example.com", "example.com"],
    ["vault.example.org", ".example.com", "example.org"],
    ["notexample.com", ".example.com", "notexample.com"],
    ["localhost", undefined, null],
    ["127.0.0.1", undefined, null],
    ["[::1]", undefined, null],
  ])("%s with scope %s -> %s", (host, scope, domain) => {
    expect(themeCookieDomain(host, scope)).toBe(domain);
  });
});

/** A browser's cookie store for one host: host-only and domain cookies are
 *  separate, the older one is sent first, and public suffixes are refused. */
function fakeCookies(hostname: string) {
  const jar: { name: string; value: string; domain: string | null }[] = [];
  vi.stubGlobal("window", { location: { hostname, protocol: "https:" } });
  vi.stubGlobal("document", {
    get cookie() {
      return jar.map((c) => `${c.name}=${c.value}`).join("; ");
    },
    set cookie(raw: string) {
      const [pair, ...attrs] = raw.split("; ");
      const [name, value] = pair.split("=");
      const get = (key: string) =>
        attrs.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1);
      const domain = get("domain") ?? null;
      if (domain === "github.io") return;
      const at = jar.findIndex((c) => c.name === name && c.domain === domain);
      if (get("max-age") === "0") {
        if (at >= 0) jar.splice(at, 1);
      } else if (at >= 0) jar[at].value = value;
      else jar.push({ name, value, domain });
    },
  });
  return jar;
}

describe("theme cookies", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("writes on the parent domain and drops the host's own copy", () => {
    const jar = fakeCookies("vault.example.com");
    jar.push({ name: "ashy_theme", value: "glacier", domain: null });
    writeThemeCookie("ashy_theme", "mint");
    expect(jar).toEqual([
      { name: "ashy_theme", value: "mint", domain: "example.com" },
    ]);
  });

  it("falls back to the host on a public suffix", () => {
    const jar = fakeCookies("someone.github.io");
    writeThemeCookie("ashy_mode", "dark");
    expect(jar).toEqual([{ name: "ashy_mode", value: "dark", domain: null }]);
  });

  it("moves an older host cookie over, unless a shared one exists", () => {
    const jar = fakeCookies("vault.example.com");
    jar.push({ name: "ashy_theme", value: "glacier", domain: null });
    jar.push({ name: "ashy_gray", value: "steel", domain: null });
    jar.push({ name: "ashy_gray", value: "sand", domain: "example.com" });
    expect(shareThemeCookies()).toBe(true);
    expect(shareThemeCookies()).toBe(false);
    expect(readThemeCookie("ashy_theme")).toBe("glacier");
    expect(readThemeCookie("ashy_gray")).toBe("sand");
    expect(jar.every((c) => c.domain === "example.com")).toBe(true);
  });
});
