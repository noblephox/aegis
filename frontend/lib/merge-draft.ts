import type { PathRule } from "@/lib/aegis-api";

/** What somebody else's save did to a list that is being edited here. */
export type ListNews = {
  added: string[];
  changed: string[];
  removed: string[];
  /** They put it in another order, and nobody did here. */
  order: boolean;
  /** Changed on both sides: mine stay. */
  both: string[];
};

const nameOf = (rule: PathRule) => rule.path.trim().toLowerCase();
const textOf = (rule: PathRule) =>
  JSON.stringify([
    nameOf(rule),
    rule.access,
    rule.access === "groups" ? [...rule.groups].sort() : [],
  ]);

/**
 * Puts `news` into `into`, each after the rule it stands behind in `from`, else
 * before the one it stands above there, else at the end. Rules that `from` does
 * not know keep their place right behind their neighbour.
 */
function place<T extends PathRule>(
  into: T[],
  news: T[],
  from: PathRule[],
): T[] {
  const out = [...into];
  const order = from.map(nameOf);
  const at = (name: string) => out.findIndex((r) => nameOf(r) === name);
  for (const rule of news) {
    const own = order.indexOf(nameOf(rule));
    const above = order.slice(0, own).findLast((name) => at(name) >= 0);
    const below = order.slice(own + 1).find((name) => at(name) >= 0);
    let i = out.length;
    if (above !== undefined) {
      i = at(above) + 1;
      while (i < out.length && !order.includes(nameOf(out[i]))) i++;
    } else if (below !== undefined) i = at(below);
    out.splice(i, 0, rule);
  }
  return out;
}

/** `mine` and `theirs`, both made from `base`, in one list. */
export function mergeRules<T extends PathRule>(
  base: readonly T[],
  mine: readonly T[],
  theirs: readonly T[],
): { rules: T[]; news: ListNews } {
  const byName = (rules: readonly T[]) =>
    new Map(rules.map((r) => [nameOf(r), r]));
  const [was, here, there] = [byName(base), byName(mine), byName(theirs)];
  const news: ListNews = {
    added: [],
    changed: [],
    removed: [],
    order: false,
    both: [],
  };
  const isSame = (a?: T, b?: T) => (a && b ? textOf(a) === textOf(b) : a === b);

  const kept = mine.flatMap((rule) => {
    const name = nameOf(rule);
    const [old, other] = [was.get(name), there.get(name)];
    if (isSame(old, other) || isSame(rule, other)) return rule;
    if (!isSame(rule, old)) {
      news.both.push(rule.path.trim());
      return rule;
    }
    if (!other) {
      news.removed.push(rule.path.trim());
      return [];
    }
    news.changed.push(rule.path.trim());
    return { ...rule, access: other.access, groups: other.groups };
  });
  const fresh = theirs.filter((rule) => {
    const name = nameOf(rule);
    if (here.has(name)) return false;
    if (!was.has(name)) {
      news.added.push(rule.path);
      return true;
    }
    // Taken away here, and changed there.
    if (!isSame(was.get(name), rule)) news.both.push(rule.path);
    return false;
  });

  const common = (rules: readonly T[]) =>
    rules
      .map(nameOf)
      .filter((n) => was.has(n) && here.has(n) && there.has(n))
      .join("\n");
  if (common(theirs) !== common(base) && common(mine) !== common(theirs)) {
    if (common(mine) === common(base)) {
      news.order = true;
      const order = theirs.map(nameOf);
      const known = kept
        .filter((r) => there.has(nameOf(r)))
        .sort((a, b) => order.indexOf(nameOf(a)) - order.indexOf(nameOf(b)));
      const own = kept.filter((r) => !there.has(nameOf(r)));
      return {
        rules: place(place(known, own, [...mine]), fresh, [...theirs]),
        news,
      };
    }
    news.both.push("the order of the paths");
  }
  return { rules: place(kept, fresh, [...theirs]), news };
}

/** The same for names whose order says nothing (groups, domains). */
export function mergeNames(
  base: readonly string[],
  mine: readonly string[],
  theirs: readonly string[],
): string[] {
  return [
    ...mine.filter((x) => !base.includes(x) || theirs.includes(x)),
    ...theirs.filter((x) => !base.includes(x) && !mine.includes(x)),
  ];
}
