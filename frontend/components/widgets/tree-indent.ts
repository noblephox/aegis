/**
 * Depth-driven left inset shared by `TreeList` rows and tree route skeletons.
 * Its own file: a server module such as loading.tsx cannot take a constant
 * from a "use client" file (tests/server-imports.test.ts).
 */
export const TREE_ROW_INDENT =
  "pl-[calc(0.75rem+min(var(--depth),6)*1rem)] @lg/tree:pl-[calc(0.75rem+min(var(--depth),6)*1.5rem)]"
