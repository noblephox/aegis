import { describe, expect, it } from "vitest";

import {
  coveredBy,
  listProblem,
  openParts,
  opensForGroups,
  partsText,
  ruleProblems,
  type PathAccess,
} from "@/lib/path-rules";

const to = (path: string, ...groups: string[]) => ({
  path,
  access: "groups" as const,
  groups,
});
const anyone = (path: string) => ({
  path,
  access: "anyone" as const,
  groups: [],
});
const access = (more: Partial<PathAccess>): PathAccess => ({
  rules: [],
  rest_access: "groups",
  groups: ["ops"],
  groups_match: "any",
  ...more,
});

describe("ruleProblems", () => {
  it.each([
    ["", "Enter a path, like /api/*"],
    ["api/*", "Start the path with /"],
    ["/a b", "Leave out spaces"],
    ["/a?b=1", "Leave out ?"],
    ["/*", "This is every path: use the last row for it"],
    ["/a/../b", "Leave out .. and //"],
  ])("says what is wrong with %j", (path, words) => {
    expect(ruleProblems([to(path)]).get(0)).toBe(words);
  });
  it("wants * at the end where groups are asked for", () => {
    expect(ruleProblems([to("/a/*/b")]).get(0)).toBe(
      "For groups, * can only be at the end",
    );
    expect(ruleProblems([anyone("/a/*/b"), to("/pre*")]).size).toBe(0);
  });
  it("lets good paths through, and marks the second of two", () => {
    const rules = [to("/Admin/*"), anyone("/healthz"), to("/"), to("/admin/*")];
    expect([...ruleProblems(rules)]).toEqual([[3, "This path is there twice"]]);
  });
});

describe("coveredBy", () => {
  const above = (...rules: Parameters<typeof coveredBy>[0]) =>
    coveredBy(rules, rules.length - 1)?.path ?? null;
  it.each([
    [[to("/api/*"), to("/api/admin/*")], "/api/*"],
    [[to("/api/*"), anyone("/API/health")], "/api/*"],
    // For groups /api and /api/* are the same; for anyone only what it says.
    [[to("/api/*"), to("/api")], "/api/*"],
    [[to("/api"), to("/api/*")], "/api"],
    [[to("/api/"), to("/api/x")], "/api/"],
    [[to("/api"), anyone("/api/health")], "/api"],
    [[anyone("/api"), to("/api")], null],
    [[to("/"), to("/api")], null],
    [[anyone("/api/*"), to("/api")], null],
    [[anyone("/api/*"), to("/api/*")], null],
    [[to("/api/admin/*"), to("/api/*")], null],
    [[to("/api/*"), to("/apis")], null],
    [[to("/api*"), to("/apis/x")], "/api*"],
    // Not sure, so nothing is said.
    [[anyone("/a/*/b"), anyone("/a/x/b")], null],
    [[to("/a/b/*"), anyone("/a/*/c")], null],
  ])("%j", (rules, path) => {
    expect(above(...rules)).toBe(path);
  });
});

it("does not count a rule above that is still being typed", () => {
  const good = to("/api/x");
  for (const typed of ["", "api", "/a/*/b", "/*"])
    expect(coveredBy([to(typed), good], 1)).toBeNull();
});

describe("listProblem", () => {
  it("wants some path for groups when the rest is open to anyone", () => {
    const rest_access = "anyone" as const;
    expect(listProblem({ rules: [anyone("/x")], rest_access })).toMatch(
      /^Anyone could open everything/,
    );
    expect(listProblem({ rules: [to("/x")], rest_access })).toBeNull();
    expect(listProblem({ rules: [], rest_access: "groups" })).toBeNull();
  });
});

describe("openParts", () => {
  const says = (a: PathAccess, ...groups: string[]) => {
    const parts = openParts(a, groups);
    return parts && partsText(parts);
  };
  it("tells all, all but, only and nothing apart", () => {
    const some = access({
      rules: [to("/api/*", "dev"), to("/admin/*", "ops")],
    });
    expect(says(access({}), "ops")).toBe("");
    expect(says(access({}), "dev")).toBeNull();
    expect(says(some, "ops")).toBe("All but /api/*");
    expect(says(some, "dev")).toBe("Only /api/*");
    expect(says(some, "ops", "dev")).toBe("");
    expect(says(some, "qa")).toBeNull();
  });
  it("leaves out what is open to anyone, and rules that never count", () => {
    const rules = [anyone("/hook/*"), to("/api/*", "dev"), to("/api/x", "ops")];
    expect(says(access({ rules }), "ops")).toBe("All but /api/*");
    const open = access({ rest_access: "anyone", groups: [], rules });
    expect(says(open, "dev")).toBe("");
    expect(says(open, "ops")).toBeNull();
  });
  it("says where it is the other way round, by a rule above", () => {
    const rules = [to("/admin/help", "ops"), to("/admin/*", "dev")];
    expect(says(access({ rules }), "ops")).toBe(
      "All but /admin/* (there only /admin/help)",
    );
    expect(says(access({ rules }), "dev")).toBe(
      "Only /admin/* (not /admin/help)",
    );
  });
  it("asks for every group of the rest where an old project does", () => {
    const both = access({ groups: ["ops", "dev"], groups_match: "all" });
    expect(says(both, "ops")).toBeNull();
    expect(says(both, "ops", "dev")).toBe("");
  });
  it("shortens a long list", () => {
    const rules = ["/a", "/b", "/c", "/d", "/e"].map((p) => to(p, "dev"));
    expect(says(access({ rules }), "dev")).toBe("Only /a, /b, /c and 2 more");
  });
});

it("knows when nobody gets in at all", () => {
  expect(opensForGroups(access({ groups: [] }))).toBe(false);
  expect(opensForGroups(access({ groups: [], rules: [to("/x")] }))).toBe(false);
  expect(opensForGroups(access({ groups: [], rules: [to("/x", "a")] }))).toBe(
    true,
  );
});
