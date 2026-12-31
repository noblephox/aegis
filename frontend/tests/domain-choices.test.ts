import { expect, it } from "vitest";

import {
  asLabel,
  domainChoices,
  domainOf,
  takenNames,
  whyNoChoice,
} from "@/lib/domain-choices";

const domains = ["example.com", "example.org"];
const offer = (typed: string, had: string[] = [], project = "") =>
  domainChoices({ typed, domains, had, project });

it("offers a word under every domain", () => {
  expect(offer("docs")).toEqual(["docs.example.com", "docs.example.org"]);
  expect(offer(" Docs. ")).toEqual(["docs.example.com", "docs.example.org"]);
});

it("offers a whole name as it is, and finishes one that was begun", () => {
  expect(offer("docs.example.org")).toEqual(["docs.example.org"]);
  expect(offer("https://docs.example.org/a?b")).toEqual(["docs.example.org"]);
  expect(offer("docs.example.o")).toEqual(["docs.example.org"]);
  expect(offer("a.docs.exa")).toEqual([
    "a.docs.example.com",
    "a.docs.example.org",
  ]);
  expect(offer("example.org")).toEqual(["example.org"]);
});

it("never offers a name under none of the domains", () => {
  for (const typed of ["wiki.example.net", "x", "a_b", "-", "http://", "é"])
    for (const name of offer(typed))
      expect(domains.some((d) => name === d || name.endsWith(`.${d}`))).toBe(
        true,
      );
  for (const typed of ["a_b", "wiki.example.net"])
    expect(offer(typed)).toEqual([]);
  expect(whyNoChoice("wiki.example.net", domains)).toBe(
    "wiki.example.net is under none of your domains",
  );
  expect(whyNoChoice("a_b", domains)).toMatch(/letters/);
  for (const typed of ["", "docs", "docs.exa", "docs.example.org"])
    expect(whyNoChoice(typed, domains)).toBeNull();
});

it("starts with the names of the project, then its own under each domain", () => {
  expect(offer("", ["old.example.net"], "My Wiki!")).toEqual([
    "old.example.net",
    "my-wiki.example.com",
    "my-wiki.example.org",
    "example.com",
    "example.org",
  ]);
  expect(offer("old", ["old.example.net"])).toContain("old.example.net");
  expect(asLabel("--")).toBe("");
});

it("knows which domain a foreign name needs", () => {
  expect(domainOf("https://wiki.example.net/a")).toBe("example.net");
  expect(domainOf("example.net")).toBe("example.net");
  expect(domainOf("a_b")).toBe("");
});

it("moves no name when it is ticked", () => {
  const list = (typed: string, ticked: string[]) =>
    domainChoices({ typed, domains, had: [], ticked, project: "" });
  expect(list("docs", ["docs.example.org"])).toEqual(offer("docs"));
  expect(list("", ["docs.example.org"])).toEqual([
    "example.com",
    "example.org",
    "docs.example.org",
  ]);
});

it("knows whose a name is", () => {
  const taken = takenNames(
    {
      domains: [
        {
          name: "example.com",
          primary: true,
          dns: "manual",
          auto_dns: true,
          certificates: "port80",
          hosts: [
            { host: "auth.example.com", project: "", state: "ok" },
            { host: "wiki.example.com", project: "wiki", state: "ok" },
          ],
        },
      ],
      other_hosts: [{ host: "a.example.net", project: "a", state: "off" }],
      server_ips: [],
    },
    "wiki",
  );
  expect([...taken]).toEqual([
    ["auth.example.com", "SSO portal"],
    ["a.example.net", "a"],
  ]);
});
