export const CANONICAL_OPERATOR_HEADER = "X-Forwarded-User";
export const AUTH_METHOD_HEADER = "X-Auth-Method";
export const DEFAULT_OPERATOR_NAME = "Anonymous";

export type AuthMode = "public" | "headers" | "proxy";

export type AuthConfig = {
  mode: AuthMode;
  loginEndpoint?: string;
  logoutEndpoint?: string;
  loginUrl?: string;
  scope?: string;
  confirmLogout?: boolean;
  allowCrossOrigin?: boolean;
};

export type AshyMeta = {
  productName: string;
  description: string;
  numbers: {
    locale: string;
    groupSeparator: string | null;
  };
  operatorHeader: string;
  authMethodHeader?: string;
  auth?: AuthConfig;
  apiTimeoutMs?: number;
  stripTrailingSlash?: boolean;
  defaultMode?: string;
  defaultTheme?: string;
  defaultGray?: string;
  defaultContrast?: string;
  brand?: {
    tile: string;
    glyph: string;
  };
};

export const ashyMeta: AshyMeta = {
  productName: "Aegis",
  description:
    "Aegis v2 — single-server zero-trust CA, SSO, and Caddy access control.",
  numbers: { locale: "en-US", groupSeparator: null },
  operatorHeader: CANONICAL_OPERATOR_HEADER,
  auth: {
    mode: "headers",
  },
  defaultMode: "light",
  defaultTheme: "cornflower",
  defaultGray: "graphite",
  defaultContrast: "balanced",
  stripTrailingSlash: false,
};
