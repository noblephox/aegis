export type CheckedField = "name" | "domain" | "upstream";

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = new RegExp(`^${LABEL}(?:\\.${LABEL})+\\.?$`, "i");

/**
 * What is wrong with a project's fields, for the screen. The daemon checks
 * more (internal/caddy/validate.go) and has the last word.
 */
export function projectProblems(
  draft: Record<CheckedField, string>,
): Partial<Record<CheckedField, string>> {
  const problems: Partial<Record<CheckedField, string>> = {};
  const name = draft.name.trim();
  if (!name) problems.name = "Enter a name";
  else if (new TextEncoder().encode(name).length > 120)
    problems.name = "Use up to 120 characters";

  const domain = draft.domain.trim();
  if (!domain) problems.domain = "Enter a domain";
  else if (domain.length > 253 || !DOMAIN.test(domain))
    problems.domain = "Enter only the full name, like app.example.com";

  const upstream = draft.upstream.trim();
  const address = /^(?:[a-z]+:\/\/)?(.*):(\d+)$/i.exec(upstream);
  if (!upstream || upstream.startsWith(":"))
    problems.upstream = "Enter where the app listens, like 127.0.0.1:3000";
  else if (!address)
    problems.upstream = "End it with the app's port, like 127.0.0.1:3000";
  else if (Number(address[2]) < 1 || Number(address[2]) > 65535)
    problems.upstream = "The port must be from 1 to 65535";
  return problems;
}
