import { expect, it } from "vitest";

import type { AegisProject, DomainsResponse, UsedName } from "@/lib/aegis-api";
import { projectState } from "@/lib/project-state";

const p = {
  enabled: true,
  domains: ["a.example.com", "b.example.com"],
  auth_mode: "public",
} as AegisProject;
const dns = (...states: UsedName["state"][]): DomainsResponse => ({
  domains: [],
  other_hosts: states.map((state, i) => ({
    host: p.domains[i],
    project: "a",
    state,
  })),
  server_ips: [],
});

it("says enabled only when some name can work", () => {
  expect(projectState(p, null)).toBe("enabled");
  expect(projectState(p, dns("missing", "failed"))).toBe("lost");
  expect(projectState(p, dns("missing", "ok"))).toBe("enabled");
  // One that was just added: not looked up yet.
  expect(projectState(p, dns("missing"))).toBe("lost");
  expect(projectState(p, dns("missing", "unknown"))).toBe("lost");
  // A proxy in front may still bring people here.
  expect(projectState(p, dns("wrong", "wrong"))).toBe("enabled");
  expect(projectState(p, dns("unknown", "unknown"))).toBe("enabled");
  expect(projectState({ ...p, enabled: false }, dns("missing"))).toBe(
    "disabled",
  );
  expect(projectState({ ...p, domains: [] }, dns())).toBe("unserved");
});
