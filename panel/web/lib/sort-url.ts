/**
 * Shared URL query-parameter parsers and normalizers for list screens,
 * SSR pages, `useSearchState`, and demo stores. Kept pure (no React or UI
 * imports) so SSR, client hydration, and API handlers agree on first paint.
 */

/**
 * Resolve legacy `?sort=<field>&dir=<asc|desc>` query parameters into a signed
 * sort token (`field`, `-field`, or `none`). Shared by SSR list pages and
 * `useSearchState(..., { legacySortDir: true })` so hydration matches SSR on
 * first paint before the client normalizes the URL with `history.replaceState`.
 */
export function resolveLegacySort(
  sort: string | null | undefined,
  dir: string | null | undefined,
  defaultSort: string
): string {
  const rawSort = sort?.trim() || ""
  const rawDir = dir?.trim().toLowerCase() || ""

  if (rawSort === "none" || rawSort.startsWith("-")) {
    return rawSort
  }
  if (rawDir === "desc" || rawDir === "asc") {
    const field = rawSort || defaultSort.replace(/^-/, "")
    if (!field || field === "none") return defaultSort
    return rawDir === "desc" ? `-${field}` : field
  }
  return rawSort || defaultSort
}

/**
 * Parse a 1-based page URL/query param as a positive integer (`Math.trunc`),
 * falling back to `1` for empty, non-finite, or `< 1` values (such as
 * `?page=1.5`, `?page=0`, `?page=-2`, or `?page=abc`).
 */
export function parsePageParam(
  raw: string | number | null | undefined
): number {
  if (raw === null || raw === undefined || raw === "") return 1
  const parsed = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(parsed)) return 1
  return Math.max(1, Math.trunc(parsed))
}

/**
 * Normalize a signed URL sort token (`field`, `-field`, or `none`) against
 * the table's allowed sortable field names. Preserves `"none"` (explicit
 * unsorted state in the 3-state sort cycle) and falls back to `defaultSort`
 * for empty or unrecognized tokens (such as `?sort=bogus`).
 */
export function normalizeSortToken(
  raw: string | null | undefined,
  validFields: readonly string[],
  defaultSort: string
): string {
  const token = raw?.trim() || ""
  if (!token) return defaultSort
  if (token === "none") return "none"
  const field = token.startsWith("-") ? token.slice(1) : token
  if (field && validFields.includes(field)) return token
  return defaultSort
}

/**
 * Resolve a URL/API sort token (with optional legacy `dir`) into `{ field, dir, token }`
 * for server/store sorting. Unrecognized tokens fall back to `defaultSort`, and
 * `"none"` uses `defaultSort`'s field and direction while preserving `"none"` as `token`.
 */
export function resolveSortOrder<F extends string>(
  raw: string | null | undefined,
  validFields: readonly F[],
  defaultSort: string,
  legacyDir?: string | null
): { field: F; dir: 1 | -1; token: string } {
  const resolved = legacyDir
    ? resolveLegacySort(raw, legacyDir, defaultSort)
    : raw
  const token = normalizeSortToken(resolved, validFields, defaultSort)
  const effective = token === "none" ? defaultSort : token
  const desc = effective.startsWith("-")
  const field = (desc ? effective.slice(1) : effective) as F
  return { field, dir: desc ? -1 : 1, token }
}
