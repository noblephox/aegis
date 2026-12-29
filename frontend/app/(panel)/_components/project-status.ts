import { defineStatuses } from "@/components/kit/status-badge";

/** The looks of `projectState`. */
export const PROJECT_STATUS = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
  unserved: { tone: "warn", label: "No domains" },
  lost: { tone: "danger", label: "No DNS" },
  closed: { tone: "danger", label: "Nobody gets in" },
});
