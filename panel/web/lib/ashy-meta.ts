/**
 * Matches generic username headers injected by an upstream auth layer:
 * `X-Auth-Username`, `X-mTLS-Auth-Username`, `X-stuff-Auth-Username`, etc.
 */
export const AUTH_USERNAME_HEADER_RE = /^x-(?:[a-z0-9-]+-)?auth-username$/i

/** Fallback display label when no username header is provided. */
export const DEFAULT_OPERATOR_NAME = "Anonymous"

export type AshyMeta = {
  productName: string
  description: string
  numbers: {
    locale: string
    groupSeparator: string | null
  }
  operatorHeader: string
  apiTimeoutMs?: number
  stripTrailingSlash?: boolean
  defaultMode?: string
  defaultTheme?: string
  defaultGray?: string
  defaultContrast?: string
  brand?: {
    tile: string
    glyph: string
  }
}

export const ashyMeta: AshyMeta = {
  productName: "Aegis",
  description: "Aegis Panel — Caddy sites and multi-method access control.",
  numbers: { locale: "en-US", groupSeparator: null },
  operatorHeader: "X-Auth-Username",
  defaultMode: "dual",
  defaultTheme: "glacier",
  defaultGray: "graphite",
  defaultContrast: "balanced",
  stripTrailingSlash: true,
}
