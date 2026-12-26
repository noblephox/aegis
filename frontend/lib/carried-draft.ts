/**
 * What was typed into the "New project" form while the project was being
 * created: the project's own page opens with it.
 */
let carried: { id: number; draft: unknown } | null = null;

export const carryDraft = (id: number, draft: unknown) => {
  carried = { id, draft };
};
export const carriedDraft = <T>(id: number | undefined): T | null =>
  carried !== null && carried.id === id ? (carried.draft as T) : null;
export const dropCarriedDraft = () => {
  carried = null;
};
