import { defineStatuses } from "@/components/kit/status-badge";

/** Where a name leads. */
export const NAME_STATUS = defineStatuses({
  ok: { tone: "ok", label: "Leads here" },
  new: { tone: "info", label: "In a moment" },
  missing: { tone: "danger", label: "Leads nowhere" },
  wrong: { tone: "danger", label: "Leads elsewhere" },
  failed: { tone: "danger", label: "Not set" },
  unknown: { tone: "neutral", label: "Not known" },
  off: { tone: "neutral", label: "Project disabled" },
});

/** The looks of `domainState`. */
export const DOMAIN_STATUS = defineStatuses({
  ok: { tone: "ok", label: "Works" },
  unused: { tone: "neutral", label: "Not used" },
  new: { tone: "info", label: "In a moment" },
  refused: { tone: "danger", label: "Token refused" },
  readonly: { tone: "danger", label: "Token can't edit" },
  pending: { tone: "warn", label: "Not at Cloudflare" },
  lost: { tone: "danger", label: "No DNS" },
  partly: { tone: "danger", label: "Some without DNS" },
  certificate: { tone: "danger", label: "No certificate" },
  unknown: { tone: "neutral", label: "Not known" },
});

/** Whether an address leads to this server. */
export const ADDRESS_STATUS = defineStatuses({
  here: { tone: "ok", label: "Leads here" },
  unconfirmed: { tone: "warn", label: "Can't confirm" },
  other: { tone: "danger", label: "Leads elsewhere" },
});

/** A certificate that comes through Cloudflare. */
export const CERTIFICATE_STATUS = defineStatuses({
  ok: { tone: "ok", label: "Works" },
  waiting: { tone: "info", label: "In a moment" },
  failed: { tone: "danger", label: "Failed" },
});

/** What a Cloudflare token can do. */
export const TOKEN_STATUS = defineStatuses({
  none: { tone: "neutral", label: "Not connected" },
  ok: { tone: "ok", label: "Token works" },
  refused: { tone: "danger", label: "Token refused" },
  readonly: { tone: "danger", label: "Token can't edit" },
  pending: { tone: "warn", label: "Not in use there" },
  unknown: { tone: "neutral", label: "No answer" },
});
