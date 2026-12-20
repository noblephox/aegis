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

/** Strips trailing slashes while preserving root `"/"`. */
export function normalizePath(pathname: string): string {
  if (!pathname) return "/"
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname
}

/**
 * Infers the active Next.js `basePath` by comparing the browser's full
 * `window.location.pathname` against Next's `usePathname()` (which strips
 * `basePath`). Returns `""` when no `basePath` is mounted.
 */
export function detectBasePath(
  windowPathname: string,
  appPathname: string | null | undefined
): string {
  if (!appPathname || !appPathname.startsWith("/")) return ""
  const win = normalizePath(windowPathname)
  const app = normalizePath(appPathname)
  if (app === "/") return win === "/" ? "" : win
  if (!win.endsWith(app)) return ""
  const prefix = win.slice(0, win.length - app.length)
  return prefix.startsWith("/") ? prefix : ""
}

/** True when `pathname` is equal to `basePath` or sits directly beneath it. */
export function isWithinBasePath(pathname: string, basePath: string): boolean {
  if (!basePath) return true
  const norm = normalizePath(pathname)
  const base = normalizePath(basePath)
  return norm === base || norm.startsWith(`${base}/`)
}

/** Removes a leading `basePath` prefix so a DOM href becomes app-relative for Next's router. */
export function stripBasePath(pathname: string, basePath: string): string {
  if (!basePath) return pathname
  const base = normalizePath(basePath)
  if (pathname === base) return "/"
  if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length) || "/"
  return pathname
}

/** Appends `; Secure` to browser-written preference cookies on HTTPS origins. */
export function cookieSecureAttr(): string {
  return typeof window !== "undefined" && window.location.protocol === "https:"
    ? "; Secure"
    : ""
}
