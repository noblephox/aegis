import { describe, expect, it } from "vitest";

import {
  groupsLockout,
  nextStep,
  isPanelProject,
  parseAuthMethod,
  parseGroupList,
  projectLockout,
  userLockout,
  type OperatorContext,
  type ProjectDraft,
} from "@/lib/lockout";

const op: OperatorContext = {
  username: "alice",
  groups: ["ops", "sudo"],
  method: "mtls",
  panelDomain: "aegis.example.com",
  panelGroups: ["sudo"],
};

const panel: ProjectDraft = {
  domain: "aegis.example.com",
  enabled: true,
  auth_mode: "protected",
  mtls_enabled: true,
  sso_enabled: false,
  token_enabled: false,
  groups: ["sudo"],
};

describe("parsers", () => {
  it("reads auth methods and group lists", () => {
    expect(parseAuthMethod(" MTLS ")).toBe("mtls");
    expect(parseAuthMethod("basic")).toBe("basic");
    expect(parseAuthMethod("kerberos")).toBeNull();
    expect(parseGroupList("ops, sudo,,")).toEqual(["ops", "sudo"]);
    expect(parseGroupList(undefined)).toEqual([]);
  });

  it("recognises the panel project by its saved domain", () => {
    expect(isPanelProject(op, "aegis.example.com")).toBe(true);
    expect(isPanelProject(op, "grafana.example.com")).toBe(false);
    expect(isPanelProject(null, "aegis.example.com")).toBe(false);
  });
});

describe("projectLockout", () => {
  it("allows a safe change", () => {
    expect(projectLockout(op, { ...panel, groups: ["sudo", "ops"] })).toEqual(
      [],
    );
  });
  it("flags disabling, losing groups and losing the sign-in method", () => {
    expect(projectLockout(op, { ...panel, enabled: false })).toHaveLength(1);
    expect(projectLockout(op, { ...panel, groups: ["billing"] })).toHaveLength(
      1,
    );
    expect(projectLockout(op, { ...panel, groups: [] })).toHaveLength(1);
    expect(
      projectLockout(op, { ...panel, mtls_enabled: false, sso_enabled: true }),
    ).toHaveLength(1);
    expect(
      projectLockout(
        { ...op, method: "basic" },
        { ...panel, mtls_enabled: true, sso_enabled: false },
      ),
    ).toHaveLength(1);
    expect(
      projectLockout(
        { ...op, method: "basic" },
        { ...panel, mtls_enabled: false, sso_enabled: true },
      ),
    ).toEqual([]);
  });
  it("ignores groups and methods for a public panel but still flags a move", () => {
    expect(
      projectLockout(op, { ...panel, auth_mode: "public", groups: [] }),
    ).toEqual([]);
    expect(
      projectLockout(op, { ...panel, domain: "x.example.com" }),
    ).toHaveLength(1);
  });
  it("does nothing without an operator", () => {
    expect(projectLockout(null, { ...panel, enabled: false })).toEqual([]);
  });
});

describe("userLockout", () => {
  it("only guards the operator's own account", () => {
    expect(userLockout(op, "bob", { kind: "disable" })).toEqual([]);
    expect(userLockout(op, "alice", { kind: "disable" })).toHaveLength(1);
    expect(userLockout(op, "alice", { kind: "delete" })).toHaveLength(1);
  });
  it("flags leaving every panel group", () => {
    expect(
      userLockout(op, "alice", { kind: "groups", groups: ["ops"] }),
    ).toHaveLength(1);
    expect(
      userLockout(op, "alice", { kind: "groups", groups: ["sudo"] }),
    ).toEqual([]);
  });
  it("flags revoking the credential in use", () => {
    expect(
      userLockout(op, "alice", { kind: "revoke", method: "mtls" }),
    ).toHaveLength(1);
    expect(
      userLockout(op, "alice", { kind: "revoke", method: "token" }),
    ).toEqual([]);
    expect(
      userLockout({ ...op, method: "basic" }, "alice", {
        kind: "revoke",
        method: "sso",
      }),
    ).toHaveLength(1);
  });
});

describe("replacing a credential", () => {
  it("warns for the one the operator came with, and only then", () => {
    const own = { kind: "replace", method: "mtls" } as const;
    expect(userLockout(op, "alice", own)[0]).toContain("replacing it ends");
    expect(userLockout(op, "bob", own)).toEqual([]);
    expect(
      userLockout(op, "alice", { kind: "replace", method: "sso" }),
    ).toEqual([]);
    for (const method of ["sso", "basic"] as const)
      expect(
        userLockout({ ...op, method }, "alice", {
          kind: "replace",
          method: "sso",
        }),
      ).toHaveLength(1);
  });
  it("says what to do right after", () => {
    expect(nextStep("mtls")).toBe(
      "Install the new certificate before closing this page.",
    );
  });
});

describe("groupsLockout", () => {
  it("flags deleting the operator's last panel group", () => {
    expect(groupsLockout(op, ["sudo"])).toHaveLength(1);
    expect(groupsLockout(op, ["ops"])).toEqual([]);
    expect(
      groupsLockout({ ...op, panelGroups: ["sudo", "ops"] }, ["sudo"]),
    ).toEqual([]);
  });
});
