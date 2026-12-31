import { expect, it } from "vitest";

import { accessOf } from "@/lib/access";
import type { AegisProject, AegisUser } from "@/lib/aegis-api";
import { partsText } from "@/lib/path-rules";

const project = (name: string, more: Partial<AegisProject>) =>
  ({
    name,
    domains: [`${name}.example.com`],
    enabled: true,
    auth_mode: "protected",
    groups: ["ops"],
    groups_match: "any",
    rules: [],
    rest_access: "groups",
    mtls_enabled: false,
    sso_enabled: true,
    token_enabled: false,
    ...more,
  }) as AegisProject;

const NOW = "2026-12-28T00:00:00Z";

it("says what a user can open, and what is missing", () => {
  const user = { groups: ["ops", "dev"], sso: {} } as AegisUser;
  const found = accessOf(
    user,
    [
      project("vault", { sso_enabled: false, mtls_enabled: true }),
      project("wiki", { groups: ["family", "dev"] }),
      project("both", { groups: ["ops", "family"], groups_match: "all" }),
      project("off", { enabled: false }),
      project("open", { auth_mode: "public" }),
      project("nobody", { groups: [] }),
      project("nowhere", { domains: [] }),
    ],
    NOW,
  );
  expect(found.map((a) => [a.project.name, a.needs])).toEqual([
    ["wiki", null],
    ["vault", "Needs a certificate"],
    ["nowhere", "It has no domain"],
  ]);
});

it("does not count what has expired", () => {
  const old = { expires_at: "2026-12-01T00:00:00Z" };
  const api = project("api", { sso_enabled: false, token_enabled: true });
  const both = project("both", { token_enabled: true });
  const user = { groups: ["ops"], token: old } as AegisUser;
  expect(accessOf(user, [api], NOW)[0].needs).toBe("The API token has expired");
  expect(
    accessOf({ ...user, sso: {} } as AegisUser, [api, both], NOW).map((a) => [
      a.project.name,
      a.needs,
    ]),
  ).toEqual([
    ["both", null],
    ["api", "The API token has expired"],
  ]);
});

it("counts a project that opens only in part, and says through which group", () => {
  const rule = (path: string, ...groups: string[]) => ({
    path,
    access: "groups" as const,
    groups,
  });
  const user = { groups: ["dev"], sso: {} } as AegisUser;
  const found = accessOf(
    user,
    [
      project("api", { rules: [rule("/api/*", "dev", "qa")] }),
      project("admin", { groups: ["dev"], rules: [rule("/admin/*", "ops")] }),
      project("other", { rules: [rule("/x/*", "ops")] }),
    ],
    NOW,
  );
  expect(found.map((a) => [a.project.name, partsText(a.parts), a.via])).toEqual(
    [
      ["api", "Only /api/*", ["dev"]],
      ["admin", "All but /admin/*", ["dev"]],
    ],
  );
});
