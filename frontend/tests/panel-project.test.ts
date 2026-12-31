import { describe, expect, it } from "vitest";

import type { OperatorContext } from "@/lib/lockout";
import { panelRisk, type PanelProject } from "@/lib/panel-project";

const op: OperatorContext = {
  username: "alice",
  groups: ["ops", "sudo"],
  method: "mtls",
  panelGroups: ["sudo"],
};
const panel: PanelProject = {
  domains: ["aegis.example.com"],
  server: "",
  upstream: "127.0.0.1:3100",
  enabled: true,
  auth_mode: "protected",
  mtls_enabled: true,
  sso_enabled: true,
  token_enabled: false,
  groups: ["sudo"],
  rules: [],
  rest_access: "groups",
};
const anyone = (path: string) => ({
  path,
  access: "anyone" as const,
  groups: [],
});
const open: PanelProject = {
  ...panel,
  auth_mode: "public",
  mtls_enabled: false,
  sso_enabled: false,
  groups: [],
};

describe("panelRisk", () => {
  it("is quiet about what costs nobody the panel", () => {
    expect(panelRisk(op, panel, panel)).toBeNull();
    expect(
      panelRisk(op, panel, { ...panel, groups: ["sudo", "dev"] }),
    ).toBeNull();
    expect(panelRisk(op, panel, { ...panel, sso_enabled: false })).toBeNull();
    expect(
      panelRisk(op, { ...panel, rules: [anyone("/x")] }, panel),
    ).toBeNull();
    expect(panelRisk(null, open, open)).toBeNull();
    const more = { ...panel, domains: [...panel.domains, "b.example.com"] };
    expect(panelRisk(op, panel, more)).toBeNull();
  });
  it("asks before the panel is open to everyone", () => {
    const risk = panelRisk(op, panel, open);
    expect(risk?.title).toBe("Anyone could manage Aegis");
    expect(risk?.lockout).toBe(false);
    const rest = panelRisk(op, panel, { ...panel, rest_access: "anyone" });
    expect(rest?.title).toBe("Anyone could manage Aegis");
  });
  it.each([
    ["groups", { groups: ["dev"] }],
    ["method", { mtls_enabled: false }],
    ["server", { server: "home" }],
    ["upstream", { upstream: "127.0.0.1:3999" }],
    ["domain", { domains: ["new.example.com"] }],
    ["no domain", { domains: [] }],
    ["path for anyone", { rules: [anyone("/api/*")] }],
    [
      "path for a group",
      {
        rules: [{ path: "/api/*", access: "groups" as const, groups: ["dev"] }],
      },
    ],
    ["disable", { enabled: false }],
  ])("asks about %s", (_, change) => {
    const risk = panelRisk(op, panel, { ...panel, ...change });
    expect(risk?.reasons).toHaveLength(1);
    expect(risk?.lockout).toBe(true);
  });
  it("asks when the panel is open and nobody is signed in", () => {
    expect(panelRisk(null, open, panel)?.reasons[0]).toContain("sudo");
    expect(panelRisk(null, open, { ...open, enabled: false })).not.toBeNull();
  });
  it("asks when it cannot tell how the operator signed in", () => {
    expect(
      panelRisk({ ...op, method: null }, panel, {
        ...panel,
        sso_enabled: false,
      }),
    ).not.toBeNull();
  });
});
