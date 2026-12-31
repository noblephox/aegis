import type { AegisProject, PathRule } from "@/lib/aegis-api";

/** Who may open what: the paths with a rule of their own, then all others. */
export type PathAccess = Pick<
  AegisProject,
  "rules" | "rest_access" | "groups" | "groups_match"
>;

export const MAX_RULES = 100;

/**
 * The path patterns a rule stands for. For groups /admin and /admin/* are the
 * same: the page and all below it. For anyone a path is only what it says.
 */
function patternsOf(rule: Pick<PathRule, "path" | "access">): string[] {
  const path = rule.path.trim().toLowerCase();
  const below = path.endsWith("/*");
  if (
    rule.access === "anyone" ||
    path === "/" ||
    (path.endsWith("*") && !below)
  )
    return [path];
  const bare = (below ? path.slice(0, -2) : path).replace(/\/$/, "");
  return [bare, `${bare}/*`];
}

const WILD = /[*?[]/;

/** Every path that `pattern` fits, `by` fits too. False when that is not sure. */
function includes(by: string, pattern: string): boolean {
  if (by === pattern) return true;
  const prefix = by.slice(0, -1);
  if (!by.endsWith("*") || WILD.test(prefix)) return false;
  return pattern.split(WILD)[0].startsWith(prefix);
}

/** The first rule above `at` that takes everything this one is for. One that
 *  is still being typed takes nothing. */
export function coveredBy<T extends Pick<PathRule, "path" | "access">>(
  rules: readonly T[],
  at: number,
): T | null {
  if (rulePathProblem(rules[at])) return null;
  const wanted = patternsOf(rules[at]);
  return (
    rules
      .slice(0, at)
      .find(
        (above) =>
          !rulePathProblem(above) &&
          wanted.every((w) => patternsOf(above).some((by) => includes(by, w))),
      ) ?? null
  );
}

/** What is wrong with a path, for the screen; the daemon has the last word. */
function pathProblem(raw: string): string | null {
  const path = raw.trim();
  if (!path) return "Enter a path, like /api/*";
  if (!path.startsWith("/")) return "Start the path with /";
  if (path.length > 200) return "Use up to 200 characters";
  const odd = /[^a-z0-9._~:/@!$&()+*,-]/i.exec(path)?.[0];
  if (odd) return `Leave out ${odd === " " ? "spaces" : odd}`;
  if (path !== "/" && /^[/*]+$/.test(path))
    return "This is every path: use the last row for it";
  if (path.includes("..") || path.includes("//") || `${path}/`.includes("/./"))
    return "Leave out .. and //";
  return null;
}

function rulePathProblem(
  rule: Pick<PathRule, "path" | "access">,
): string | null {
  const path = rule.path.trim();
  return (
    pathProblem(path) ??
    (path === "/" && rule.access === "anyone"
      ? "The start page alone can't be open to anyone"
      : null) ??
    (rule.access === "groups" && path.slice(0, -1).includes("*")
      ? "For groups, * can only be at the end"
      : null)
  );
}

/** What is wrong with each rule, by its place in the list. */
export function ruleProblems(
  rules: readonly Pick<PathRule, "path" | "access">[],
): Map<number, string> {
  const problems = new Map<number, string>();
  const seen = new Set<string>();
  rules.forEach((rule, i) => {
    const path = rule.path.trim().toLowerCase();
    const wrong =
      rulePathProblem(rule) ??
      (seen.has(path) ? "This path is there twice" : null);
    if (wrong) problems.set(i, wrong);
    seen.add(path);
  });
  return problems;
}

/** Why the list as a whole can't be saved, or null. */
export function listProblem(
  access: Pick<PathAccess, "rules" | "rest_access">,
): string | null {
  if (access.rules.length > MAX_RULES) return `Use up to ${MAX_RULES} paths`;
  return access.rest_access === "anyone" &&
    !access.rules.some((r) => r.access === "groups")
    ? "Anyone could open everything. Give a path to groups, or let everyone in above"
    : null;
}

/** Some group may open at least a part of it. */
export const opensForGroups = (access: PathAccess): boolean =>
  (access.rest_access !== "anyone" && access.groups.length > 0) ||
  access.rules.some((r) => r.access === "groups" && r.groups.length > 0);

/** Every group that has a say in it, each once. */
export const groupsOf = (access: PathAccess): string[] => [
  ...new Set([
    ...(access.rest_access === "anyone" ? [] : access.groups),
    ...access.rules.flatMap((r) => r.groups),
  ]),
];

/**
 * What somebody in `groups` may open by signing in: `null` nothing, else
 * `only` these paths or everything `but` those (none: all of it). `inside`
 * are paths under them where it is the other way round, by a rule above. What
 * is open to anyone does not count as theirs, and is not missing either.
 */
export type OpenParts = ({ only: string[] } | { but: string[] }) & {
  inside: string[];
};

export function openParts(
  access: PathAccess,
  groups: readonly string[],
): OpenParts | null {
  const isIn = (g: string) => groups.includes(g);
  const live = access.rules.filter(
    (rule, i) => rule.access === "groups" && !coveredBy(access.rules, i),
  );
  const mine = live.filter((r) => r.groups.some(isIn));
  const shut = live.filter((r) => !mine.includes(r));
  const pathsOf = (rules: PathRule[]) => rules.map((r) => r.path);
  const within = (rules: PathRule[], others: PathRule[]) =>
    pathsOf(rules.filter((r) => others.some((o) => coveredBy([o, r], 1))));

  const restIsOpen = access.rest_access === "anyone";
  const rest =
    !restIsOpen &&
    access.groups.length > 0 &&
    (access.groups_match === "all"
      ? access.groups.every(isIn)
      : access.groups.some(isIn));
  if (rest || (restIsOpen && mine.length > 0))
    return { but: pathsOf(shut), inside: within(mine, shut) };
  return mine.length > 0
    ? { only: pathsOf(mine), inside: within(shut, mine) }
    : null;
}

/** "Only /api/*", "All but /admin/* (there only /admin/help)"; "" for all. */
export function partsText(parts: OpenParts, most = 3): string {
  const list = (paths: string[]) =>
    paths.length > most
      ? `${paths.slice(0, most).join(", ")} and ${paths.length - most} more`
      : paths.join(", ");
  const some = "only" in parts;
  const paths = some ? parts.only : parts.but;
  if (paths.length === 0) return "";
  const inside =
    parts.inside.length > 0
      ? ` (${some ? "not" : "there only"} ${list(parts.inside)})`
      : "";
  return `${some ? "Only" : "All but"} ${list(paths)}${inside}`;
}
