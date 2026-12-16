import {
  GlobeIcon,
  LockIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react"

import { defineStatuses } from "@/components/kit/status-badge"

export const SITE_STATUS = defineStatuses({
  active: { tone: "ok", label: "Active" },
  disabled: { tone: "neutral", label: "Disabled" },
  external: { tone: "info", label: "Caddyfile", icon: GlobeIcon },
  panel: { tone: "ok", label: "Panel", icon: ShieldCheckIcon },
})

export const CADDY_HEALTH = defineStatuses({
  connected: { tone: "ok", label: "Connected" },
  unreachable: { tone: "danger", label: "Unreachable" },
})

export const AUTH_KIND = defineStatuses({
  protected: { tone: "ok", label: "Protected", icon: LockIcon },
  public: { tone: "warn", label: "Public", icon: ShieldOffIcon },
})

export const ACCOUNT_STATUS = defineStatuses({
  active: { tone: "ok", label: "Active" },
  disabled: { tone: "neutral", label: "Disabled" },
  revoked: { tone: "danger", label: "Revoked" },
  expired: { tone: "warn", label: "Expired" },
})

export function tokenState(
  enabled: boolean,
  expiresAt: string | null,
  nowMs: number
): "active" | "revoked" | "expired" {
  if (!enabled) return "revoked"
  if (expiresAt) {
    const expMs = Date.parse(expiresAt)
    if (!Number.isNaN(expMs) && nowMs > expMs) return "expired"
  }
  return "active"
}
