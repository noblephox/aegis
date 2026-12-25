/** What a sort is by; it decides the words. */
export type SortKind =
  "text" | "number" | "time" | "upcoming" | "duration" | "level"

/** What comes first, going up and going down. The one place that says it. */
const FIRST: Record<SortKind, readonly [up: string, down: string]> = {
  text: ["A–Z", "Z–A"],
  number: ["lowest", "highest"],
  time: ["oldest", "newest"],
  upcoming: ["soonest", "latest"],
  duration: ["shortest", "longest"],
  // Levels are ranked from the worst.
  level: ["worst", "best"],
}

export type SortOption = { value: string; label: string }

/** The way back to the order the list came in. */
export const DEFAULT_SORT: SortOption = { value: "none", label: "Default" }

/**
 * One choice of a Sort list, named by what comes first:
 * `sortOption("-updatedAt", "Updated", "time")` is "Updated (newest)".
 */
export function sortOption(
  token: string,
  label: string,
  kind: SortKind = "text"
): SortOption {
  return {
    value: token,
    label: `${label} (${FIRST[kind][token.startsWith("-") ? 1 : 0]})`,
  }
}
