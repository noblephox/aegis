import { describe, expect, it } from "vitest";

import { nameProblem } from "@/lib/identifier";
import {
  changedProfile,
  profileNews,
  rebaseProfile,
} from "@/lib/profile-draft";

const saved = { groups: ["dev", "ops"], note: "" };

describe("changedProfile", () => {
  it("holds only what was changed", () => {
    expect(changedProfile(saved, saved)).toEqual({});
    expect(changedProfile(saved, { ...saved, note: " on call " })).toEqual({
      note: "on call",
    });
    expect(changedProfile(saved, { ...saved, groups: ["dev"] })).toEqual({
      groups: ["dev"],
    });
    expect(changedProfile({ ...saved, note: "x" }, saved)).toEqual({
      note: "",
    });
  });
  it("does not mind the order of the groups", () => {
    expect(changedProfile(saved, { ...saved, groups: ["ops", "dev"] })).toEqual(
      {},
    );
  });
});

describe("rebaseProfile", () => {
  const fresh = { groups: ["dev"], note: "" };
  it("follows the server where nothing was typed, and keeps the rest", () => {
    expect(rebaseProfile(saved, { ...saved, note: "mine" }, fresh)).toEqual({
      groups: ["dev"],
      note: "mine",
    });
    const mine = { groups: ["ops"], note: "" };
    expect(rebaseProfile(saved, mine, fresh)).toEqual(mine);
  });
  it("is clean once the server has what was typed", () => {
    const typed = { ...saved, note: "mine " };
    const after = { ...saved, note: "mine" };
    expect(rebaseProfile(saved, typed, after)).toEqual(after);
  });
});

describe("profileNews", () => {
  it("says what somebody else changed", () => {
    expect(profileNews(saved, saved)).toEqual([]);
    expect(profileNews(saved, { groups: ["dev"], note: "away" })).toEqual([
      "Groups are now dev.",
      'The note is now "away".',
    ]);
    expect(profileNews({ groups: ["dev"], note: "x" }, saved)).toHaveLength(2);
    expect(profileNews(saved, { groups: [], note: "" })).toEqual([
      "There are no groups now.",
    ]);
  });
});

describe("nameProblem", () => {
  it("takes what the daemon takes", () => {
    for (const ok of ["ops", "billing-worker", "a.b_c", "Alice", "9lives"])
      expect(nameProblem(ok)).toBeNull();
  });
  it("says in plain words what is wrong", () => {
    for (const bad of ["", "-ops", "two words", "a/b", "é", "x".repeat(64)]) {
      const problem = nameProblem(bad);
      expect(problem).toBeTruthy();
      expect(problem).not.toMatch(/[\^[\]{}$]/);
    }
  });
});
