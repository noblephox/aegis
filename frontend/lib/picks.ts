import { picksOf } from "@/lib/facets";

/**
 * The picks in an address ("enabled,disabled") that the filter offers. One that is
 * none of them is as if it was not there: a link may be old or typed by hand.
 */
export const knownPicks = (
  value: string,
  options: readonly { value: string }[],
): string[] =>
  picksOf(value).filter((pick) => options.some((o) => o.value === pick));
