import { expect, it } from "vitest";

import { projectProblems } from "@/lib/project-check";

const good = {
  name: "Wiki",
  domains: ["wiki.example.com"],
  upstream: "[::1]:80",
  auth_mode: "protected" as const,
  rules: [],
  rest_access: "groups" as const,
};

it("lets good fields through", () => {
  expect(projectProblems(good)).toEqual({});
  expect(projectProblems({ ...good, domains: [] })).toEqual({});
  for (const upstream of ["127.0.0.1:3000", "https://app.internal:8443"])
    expect(projectProblems({ ...good, upstream })).toEqual({});
});

it("says in plain words what is wrong, for each field", () => {
  expect(
    projectProblems({
      ...good,
      name: " ",
      domains: [],
      upstream: "127.0.0.1:",
    }),
  ).toEqual({
    name: "Enter a name",
    upstream: "End it with the app's port, like 127.0.0.1:3000",
  });
  expect(
    projectProblems({
      ...good,
      domains: Array.from({ length: 51 }, (_, i) => `a${i}.example.com`),
      upstream: "127.0.0.1:70000",
    }),
  ).toEqual({
    domains: "Use up to 50 domains",
    upstream: "The port must be from 1 to 65535",
  });
});

it("looks at the paths only where somebody has to sign in", () => {
  const rules = [{ path: "api", access: "groups" as const, groups: [] }];
  expect(projectProblems({ ...good, rules })).toEqual({
    rules: "Start the path with /",
  });
  expect(projectProblems({ ...good, rules, auth_mode: "public" })).toEqual({});
});
