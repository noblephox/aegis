/** Forms stay open while a save runs: what is typed meanwhile must survive it. */

const same = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x) => b.includes(x))
    : a === b;

/** The server has `fresh` now: fields that differ from `from` stay as typed. */
export function keepTyped<T extends object>(from: T, now: T, fresh: T): T {
  const out = { ...fresh };
  for (const key of Object.keys(now) as (keyof T)[])
    if (!same(now[key], from[key])) out[key] = now[key];
  return out;
}

/** For a form that holds only the typed fields: those that were not `sent`. */
export function typedSince<T extends object>(
  typed: Partial<T>,
  sent: T,
): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(typed) as (keyof T)[])
    if (!same(typed[key], sent[key])) out[key] = typed[key];
  return out;
}
