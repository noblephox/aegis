import type { PathRule } from "@/lib/aegis-api";
import { listProblem, ruleProblems } from "@/lib/path-rules";

export type CheckedField = "name" | "domains" | "upstream" | "rules";

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = new RegExp(`^${LABEL}(?:\\.${LABEL})+\\.?$`, "i");

export const isDomain = (name: string) =>
  name.length <= 253 && DOMAIN.test(name);

/**
 * What is wrong with a project's fields, for the screen. The daemon checks
 * more (internal/caddy/validate.go) and has the last word.
 */
export function projectProblems(draft: {
  name: string;
  domains: string[];
  upstream: string;
  auth_mode: "public" | "protected";
  rules: PathRule[];
  rest_access: PathRule["access"];
}): Partial<Record<CheckedField, string>> {
  const problems: Partial<Record<CheckedField, string>> = {};
  const name = draft.name.trim();
  if (!name) problems.name = "Enter a name";
  else if (new TextEncoder().encode(name).length > 120)
    problems.name = "Use up to 120 characters";

  if (draft.domains.length > 50) problems.domains = "Use up to 50 domains";

  const upstream = draft.upstream.trim();
  const address = /^(?:[a-z]+:\/\/)?(.*):(\d+)$/i.exec(upstream);
  if (!upstream || upstream.startsWith(":"))
    problems.upstream = "Enter where the app listens, like 127.0.0.1:3000";
  else if (!address)
    problems.upstream = "End it with the app's port, like 127.0.0.1:3000";
  else if (Number(address[2]) < 1 || Number(address[2]) > 65535)
    problems.upstream = "The port must be from 1 to 65535";

  if (draft.auth_mode === "protected") {
    const wrong = [...ruleProblems(draft.rules).values()][0];
    const rules = wrong ?? listProblem(draft);
    if (rules) problems.rules = rules;
  }
  return problems;
}
