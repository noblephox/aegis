import { describe, expect, it } from "vitest";

import { formatLifetime, parseLifetime } from "@/lib/lifetime";

describe("session lifetime", () => {
  it("shows every stored value exactly", () => {
    for (const s of [300, 301, 5400, 43_200, 90_000, 604_800, 7_776_000]) {
      expect(parseLifetime(formatLifetime(s))).toBe(s);
    }
    expect(formatLifetime(5400)).toBe("90m");
    expect(formatLifetime(604_800)).toBe("7d");
  });
  it("refuses what the server refuses", () => {
    for (const t of ["", "7", "4m", "91d", "-1h", "soon"])
      expect(parseLifetime(t)).toBeNull();
  });
});
