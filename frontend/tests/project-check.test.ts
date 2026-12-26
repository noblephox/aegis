import { expect, it } from "vitest";

import { projectProblems } from "@/lib/project-check";

const good = { name: "Wiki", domain: "wiki.example.com", upstream: "[::1]:80" };

it("lets good fields through", () => {
  expect(projectProblems(good)).toEqual({});
  for (const upstream of ["127.0.0.1:3000", "https://app.internal:8443"])
    expect(projectProblems({ ...good, upstream })).toEqual({});
});

it("says in plain words what is wrong, for each field", () => {
  expect(
    projectProblems({ name: " ", domain: "", upstream: "127.0.0.1:" }),
  ).toEqual({
    name: "Enter a name",
    domain: "Enter a domain",
    upstream: "End it with the app's port, like 127.0.0.1:3000",
  });
  expect(
    projectProblems({
      ...good,
      domain: "https://wiki.example.com/",
      upstream: "127.0.0.1:70000",
    }),
  ).toEqual({
    domain: "Enter only the full name, like app.example.com",
    upstream: "The port must be from 1 to 65535",
  });
});
