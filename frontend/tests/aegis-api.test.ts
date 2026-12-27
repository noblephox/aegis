import { afterEach, expect, it, vi } from "vitest";

import {
  aegisApi,
  changedMeanwhile,
  onCaddyWaiting,
  versionLabel,
} from "@/lib/aegis-api";
import { ApiError } from "@/lib/api";
import { plainReason } from "@/lib/plain-error";

afterEach(() => vi.unstubAllGlobals());

const answer = (body: unknown, init?: ResponseInit) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), init)),
  );

it("tells when Caddy does not have a saved change yet", async () => {
  const heard = vi.fn();
  const stop = onCaddyWaiting(heard);
  answer({ groups: [] });
  await aegisApi.groupsList();
  expect(heard).not.toHaveBeenCalled();
  answer({ groups: [] }, { headers: { "X-Aegis-Caddy": "waiting" } });
  await aegisApi.groupsList();
  expect(heard).toHaveBeenCalledOnce();
  stop();
});

it("reads an empty answer", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  await expect(aegisApi.userDelete("bob")).resolves.toBeUndefined();
});

it("tells an edit of an old state from any other conflict", () => {
  const conflict = new ApiError(409, "x");
  expect(changedMeanwhile(conflict, 3, { version: 4 })).toBe(true);
  expect(changedMeanwhile(conflict, 3, { version: 3 })).toBe(false);
  expect(changedMeanwhile(conflict, 3, null)).toBe(false);
  expect(changedMeanwhile(new ApiError(400, "x"), 3, { version: 4 })).toBe(
    false,
  );
});

it("says that the disk is full, not that the daemon is down", async () => {
  const text = "The disk is full, so nothing was changed.";
  answer({ detail: text }, { status: 507 });
  const error = await aegisApi.userDelete("bob").catch((e: unknown) => e);
  expect(plainReason(error)).toBe(text);
});

it("reads the answers of a daemon from before 2.2", async () => {
  const old = { enabled: true, host: "auth.example.com", portal_port: 3200 };
  answer(old);
  expect(await aegisApi.ssoGet()).toMatchObject({
    state: "active",
    older: true,
  });
  answer({ version: "2.1.1", sso: { ...old, enabled: false } });
  expect((await aegisApi.status()).sso).toMatchObject({
    state: "off",
    older: true,
  });
  answer({ ...old, state: "waiting" });
  expect((await aegisApi.ssoGet()).older).toBeUndefined();
});

it("writes the daemon's version with one v", () => {
  expect(versionLabel("v2.2.0")).toBe("v2.2.0");
  expect(versionLabel("2.0.0-dev")).toBe("v2.0.0-dev");
});
