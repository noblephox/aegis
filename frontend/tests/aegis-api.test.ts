import { afterEach, expect, it, vi } from "vitest";

import { aegisApi, changedMeanwhile, onCaddyWaiting } from "@/lib/aegis-api";
import { ApiError } from "@/lib/api";
import { plainError } from "@/app/(panel)/_components/plain-error";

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
  expect(plainError(error)).toBe(text);
});
