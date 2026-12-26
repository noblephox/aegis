import { describe, expect, it } from "vitest";

import { ApiError, BACKEND_DOWN } from "@/lib/api";
import { plainError, plainReason } from "@/lib/plain-error";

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
  it("keeps an unknown outcome as it is for the dialog", () => {
    const err = new ApiError(504, "x", undefined, true);
    expect(plainError(err)).toBe(err);
  });
});
