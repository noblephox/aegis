import {
  CONTRAST_COOKIE,
  GRAY_COOKIE,
  MODE_COOKIE,
  THEME_COOKIE,
} from "@/lib/themes"

/*
 * Where the theme cookies live (docs/THEMES.md): on the parent domain, so
 * every panel under *.example.com shares one theme. Only the theme does;
 * sidebar, column and page-size cookies stay with their own panel.
 */

export const THEME_COOKIES = [
  MODE_COOKIE,
  THEME_COOKIE,
  GRAY_COOKIE,
  CONTRAST_COOKIE,
] as const

const YEAR = 31536000

/**
 * The domain to share the theme on, or `null` to keep it on this host.
 *
 * `scope` (`AUTH_SCOPE`, e.g. ".example.com") wins when the page is inside it.
 * Otherwise it is the host without its first label (`vault.example.com` ->
 * `example.com`), or the host itself when only two labels are left. Browsers
 * refuse a public suffix (`github.io`, `co.uk`); `writeThemeCookie` then falls
 * back to the host.
 */
export function themeCookieDomain(
  hostname: string,
  scope?: string
): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "")
  // localhost, IPv4 and IPv6 have no parent domain.
  if (!host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host)) {
    return null
  }
  const apex = scope?.trim().toLowerCase().replace(/^(\*\.|\.)/, "")
  if (apex && (host === apex || host.endsWith(`.${apex}`))) return apex
  const labels = host.split(".")
  return labels.length > 2 ? labels.slice(1).join(".") : host
}

export function readThemeCookie(name: string): string | undefined {
  for (const part of document.cookie.split(";")) {
    const at = part.indexOf("=")
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim()
    }
  }
  return undefined
}

function attributes(domain?: string | null) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  return `; path=/${domain ? `; domain=${domain}` : ""}; SameSite=Lax${secure}`
}

export function writeThemeCookie(name: string, value: string, scope?: string) {
  try {
    const domain = themeCookieDomain(window.location.hostname, scope)
    if (domain) {
      // A cookie of this host alone would hide the shared one.
      document.cookie = `${name}=; max-age=0${attributes()}`
      document.cookie = `${name}=${value}; max-age=${YEAR}${attributes(domain)}`
      if (readThemeCookie(name) === value) return
    }
    document.cookie = `${name}=${value}; max-age=${YEAR}${attributes()}`
  } catch {
    // Ignore cookie errors in restricted contexts.
  }
}

/**
 * Moves theme cookies saved on this host alone (before they were shared) to
 * the shared domain. A theme already shared wins over the old one: returns
 * whether that changed the theme the server painted.
 */
export function shareThemeCookies(scope?: string): boolean {
  let changed = false
  try {
    if (!themeCookieDomain(window.location.hostname, scope)) return false
    for (const name of THEME_COOKIES) {
      const before = readThemeCookie(name)
      if (before === undefined) continue
      document.cookie = `${name}=; max-age=0${attributes()}`
      if (readThemeCookie(name) === undefined) {
        writeThemeCookie(name, before, scope)
      }
      if (readThemeCookie(name) !== before) changed = true
    }
  } catch {
    // Ignore cookie errors in restricted contexts.
  }
  return changed
}
