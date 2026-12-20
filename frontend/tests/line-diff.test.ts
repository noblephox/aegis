import { describe, expect, it } from "vitest";

import { diffLines, diffStats } from "@/lib/line-diff";

describe("diffLines", () => {
  it("keeps equal texts as unchanged lines", () => {
    const d = diffLines("a\nb\n", "a\nb");
    expect(d.every((l) => l.kind === "same")).toBe(true);
    expect(diffStats(d)).toEqual({ added: 0, removed: 0 });
  });

  it("puts removed lines before the lines that replace them", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
    ]);
  });

  it("handles empty sides", () => {
    expect(diffStats(diffLines("", "x\ny"))).toEqual({ added: 2, removed: 0 });
    expect(diffStats(diffLines("x\ny", ""))).toEqual({ added: 0, removed: 2 });
  });
});
