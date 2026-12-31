import { describe, expect, it } from "vitest";

import { mergeNames, mergeRules } from "@/lib/merge-draft";

const to = (path: string, ...groups: string[]) => ({
  path,
  access: "groups" as const,
  groups,
});
const A = to("/a/*", "ops");
const B = to("/b/*", "ops");
const C = to("/c/*", "ops");

const merged = (...args: Parameters<typeof mergeRules>) => {
  const { rules, news } = mergeRules(...args);
  return { rules: rules.map((r) => `${r.path} ${r.groups}`), news };
};

describe("mergeRules", () => {
  it("lets in what was added elsewhere, behind mine where the place is open", () => {
    const mine = [A, to("/mine/*", "dev")];
    const { rules, news } = merged([A], mine, [A, to("/theirs/*", "qa")]);
    expect(rules).toEqual(["/a/* ops", "/mine/* dev", "/theirs/* qa"]);
    expect(news.added).toEqual(["/theirs/*"]);
    expect(news.both).toEqual([]);
    expect(merged([], [to("/m")], [to("/t")]).rules).toEqual(["/m ", "/t "]);
  });

  it("keeps a new rule above the one it was put above", () => {
    const special = to("/b/open", "qa");
    const mine = [A, B, to("/mine", "dev")];
    expect(merged([A, B], mine, [A, special, B]).rules).toEqual([
      "/a/* ops",
      "/b/open qa",
      "/b/* ops",
      "/mine dev",
    ]);
    expect(merged([B], [B], [special, B]).rules[0]).toBe("/b/open qa");
  });

  it("follows a change and a removal of what I did not touch", () => {
    const mine = [A, B, C, to("/mine")];
    const { rules, news } = merged([A, B, C], mine, [to("/a/*", "qa"), C]);
    expect(rules).toEqual(["/a/* qa", "/c/* ops", "/mine "]);
    expect(news.changed).toEqual(["/a/*"]);
    expect(news.removed).toEqual(["/b/*"]);
  });

  it("keeps mine where both changed the same rule, and names it", () => {
    const mine = [to("/a/*", "dev"), to("/b/*", "dev")];
    const { rules, news } = merged([A, B, C], mine, [
      to("/a/*", "qa"),
      to("/c/*", "qa"),
    ]);
    // b: changed here, removed there. c: removed here, changed there.
    expect(rules).toEqual(["/a/* dev", "/b/* dev"]);
    expect(news.both).toEqual(["/a/*", "/b/*", "/c/*"]);
    const same = merged([A], [to("/A/*", "qa")], [to("/a/*", "qa")]);
    expect(same.news.both).toEqual([]);
  });

  it("takes over another order unless I made one", () => {
    const mine = [A, to("/mine"), B, C];
    const theirs = merged([A, B, C], mine, [C, B, A]);
    expect(theirs.rules).toEqual([
      "/c/* ops",
      "/b/* ops",
      "/a/* ops",
      "/mine ",
    ]);
    expect(theirs.news.order).toBe(true);
    const both = merged([A, B, C], [B, A, C], [C, B, A]);
    expect(both.rules[0]).toBe("/b/* ops");
    expect(both.news.both).toEqual(["the order of the paths"]);
  });
});

it("puts names together from both sides", () => {
  expect(
    mergeNames(
      ["ops", "dev", "old"],
      ["ops", "old", "mine"],
      ["dev", "ops", "qa"],
    ),
  ).toEqual(["ops", "mine", "qa"]);
});
