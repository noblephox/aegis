/**
 * The one check for hrefs that come from data (a backend's notifications,
 * table rows, menu items, chart points). Only same-origin app paths and
 * same-page `#` fragments pass: a leading `/` not followed by `/` or `\`
 * (protocol-relative `//evil` and `/\evil` both leave the origin), or a
 * leading `#`, and no control characters or backslashes. Everything else
 * (`https://...`, `javascript:`, `data:`, `vbscript:`, `mailto:`, relative
 * `foo`, an empty string) is `undefined`, and the caller renders the content
 * without a link. It never throws.
 *
 *   safeHref("/items/12?tab=log")    // "/items/12?tab=log"
 *   safeHref("#list-table")          // "#list-table"
 *   safeHref("//evil.example/x")     // undefined
 *   safeHref("https://evil.example") // undefined
 */
export function safeHref(href: unknown): string | undefined {
  if (typeof href !== "string") return undefined
  const isPath = href[0] === "/"
  const isHash = href[0] === "#"
  if (!isPath && !isHash) return undefined
  if (isPath && (href[1] === "/" || href[1] === "\\")) return undefined
  // Tabs, newlines and other control characters are removed by the URL
  // parser ("/\t/evil" becomes "//evil"); a backslash anywhere is read as "/".
  if (/[\u0000-\u001f\u007f\\]/.test(href)) return undefined
  try {
    const base = "http://kit.invalid"
    if (new URL(href, base).origin !== base) return undefined
  } catch {
    return undefined
  }
  return href
}

/**
 * Validates a user-supplied external URL (e.g. a vault credential website).
 * Allows only `http:` and `https:` URLs with no ASCII control characters and
 * no embedded credentials (`user:pass@host`). Returns the normalized URL
 * string, or `null` when invalid or unsafe. Never throws.
 */
export function safeExternalUrl(raw: string): string | null {
  if (typeof raw !== "string") return null
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null
    }
    if (parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}
