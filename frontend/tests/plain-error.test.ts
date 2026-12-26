import { describe, expect, it } from "vitest";

import { ApiError, BACKEND_DOWN, SESSION_ENDED } from "@/lib/api";
import { caddyWaitReason, plainThrow, plainReason } from "@/lib/plain-error";

describe("plainReason", () => {
  it("never shows a bare status", () => {
    expect(plainReason(new ApiError(502, "502"))).toBe(BACKEND_DOWN);
  });
  it("unwraps what Caddy said and says that nothing changed", () => {
    const text = plainReason(
      new ApiError(
        502,
        'caddy reload failed (400): {"error":"adapting config using caddyfile adapter: ambiguous site definition: legacy.example.com"}',
      ),
    );
    expect(text).toBe(
      "Caddy refused this, so nothing was changed: ambiguous site definition: legacy.example.com",
    );
  });
  it("words CLI options and JSON fields for the screen", () => {
    for (const raw of [
      'public path "/*" would bypass auth for the entire site; use --auth public instead',
      "log_max_total_mb must be >= log_max_size_mb and <= 51200 MB",
    ]) {
      expect(plainReason(new ApiError(400, raw))).not.toMatch(/--|_mb/);
    }
  });
  it("says that the session ended, and what a full disk needs", () => {
    expect(plainReason(new ApiError(401, "Authentication required."))).toBe(
      SESSION_ENDED,
    );
    const full = "The disk is full, so nothing was changed.";
    expect(plainReason(new ApiError(507, full))).toBe(full);
  });
  it("says why Caddy is behind without sockets and JSON", () => {
    expect(
      caddyWaitReason(
        "Caddy cannot be reached: dial unix /run/x: no such file",
      ),
    ).toBe("Caddy cannot be reached");
    expect(caddyWaitReason('Caddy refuses its config: {"error":"bad"}')).toBe(
      "Caddy refuses its config: bad",
    );
  });
  it("keeps an unknown outcome as it is for the dialog", () => {
    const err = new ApiError(504, "x", undefined, true);
    expect(plainThrow(err)).toBe(err);
  });
});
