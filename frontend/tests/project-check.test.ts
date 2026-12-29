import { expect, it } from "vitest";

import { projectProblems } from "@/lib/project-check";

const good = {
  name: "Wiki",
  domains: ["wiki.example.com"],
  upstream: "[::1]:80",
};

it("lets good fields through", () => {
  expect(projectProblems(good)).toEqual({});
  expect(projectProblems({ ...good, domains: [] })).toEqual({});
  for (const upstream of ["127.0.0.1:3000", "https://app.internal:8443"])
    expect(projectProblems({ ...good, upstream })).toEqual({});
});

it("says in plain words what is wrong, for each field", () => {
  expect(
    projectProblems({ name: " ", domains: [], upstream: "127.0.0.1:" }),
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
