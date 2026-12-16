import { ashyMeta } from "@/lib/ashy-meta"

export { cn } from "cn"

/** "My App 2" → "my-app-2"; "ashy" when nothing is left. */
export function slugOf(name: string): string {
  return (
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ashy"
  )
}

/**
 * Browser-storage keys are scoped per app: several Ashy apps on one origin
 * (one host, different paths or ports behind one proxy name) would otherwise
 * share and overwrite each other's column choices, trail and scroll positions.
 * `ashyStorageKey("trail")` → `"ashy:<product-slug>:trail"`, the slug made
 * from `ashyMeta.productName`.
 */
export const ASHY_STORAGE_PREFIX = `ashy:${slugOf(ashyMeta.productName)}:`
export const ashyStorageKey = (name: string): string =>
  ASHY_STORAGE_PREFIX + name
