import { beforeEach, describe, expect, it, vi } from "vitest";

let sent: Record<string, string> = {};
vi.mock("next/headers", () => ({ headers: async () => new Headers(sent) }));
class Redirect extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error("not found");
  },
  usePathname: () => "/",
}));

const SIGNED_IN = {
  "x-forwarded-host": "auth.example.com",
  "x-forwarded-proto": "https",
  "x-proxy-secret": "s",
  "x-forwarded-user": "bob",
  "x-auth-method": "sso",
};
const HANDOFF =
  "https://auth.example.com/_auth/handoff?to=https%3A%2F%2Fwiki.example.org%2F&state=s";

beforeEach(() => {
  vi.stubEnv("PROXY_SECRET", "s");
  vi.stubEnv("AUTH_MODE", "proxy");
  vi.stubEnv("AUTH_SCOPE", ".example.com");
});

const where = async (page: Promise<unknown>) =>
  page.then(
    () => null,
    (e: unknown) => {
      if (e instanceof Redirect) return e.message;
      throw e;
    },
  );

describe("the portal's pages", () => {
  const denied = async (next: string) =>
    where(
      (await import("@/app/denied/page")).default({
        searchParams: Promise.resolve({ next }),
      }),
    );
  const login = async (next: string) =>
    where(
      (await import("@/app/login/page")).default({
        searchParams: Promise.resolve({ next }),
      }),
    );

  it("/denied never goes on by itself", async () => {
    sent = SIGNED_IN;
    for (const next of [
      "https://app.example.com/",
      HANDOFF,
      "https://evil.net/",
      "",
    ])
      expect(await denied(next)).toBeNull();
  });

  it("/denied asks a stranger to sign in, and forgets addresses that are not ours", async () => {
    sent = { ...SIGNED_IN, "x-proxy-secret": "wrong" };
    expect(await denied("https://app.example.com/x")).toContain(
      encodeURIComponent("https://app.example.com/x"),
    );
    expect(await denied("https://evil.net/x")).not.toContain("evil");
  });

  it("/login sends on somebody who is signed in, only to our addresses", async () => {
    sent = SIGNED_IN;
    expect(await login("https://app.example.com/x")).toBe(
      "https://app.example.com/x",
    );
    expect(await login(HANDOFF)).toBe(HANDOFF);
    expect(await login("https://evil.net/x")).toBe("/");
  });

  it("/login stays for a stranger, and for somebody not signed in here", async () => {
    sent = { ...SIGNED_IN, "x-proxy-secret": "wrong" };
    expect(await login("/x")).toBeNull();
    sent = { ...SIGNED_IN, "x-auth-method": "mtls" };
    expect(await login("/x")).toBeNull();
  });
});
