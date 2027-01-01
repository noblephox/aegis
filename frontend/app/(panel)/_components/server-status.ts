import { defineStatuses } from "@/components/kit/status-badge";

/** A server of the tunnel, by its state. */
export const SERVER_STATUS = defineStatuses({
  connected: { tone: "ok", label: "Connected" },
  offline: { tone: "danger", label: "Offline" },
  waiting: { tone: "info", label: "Not connected yet" },
  expired: { tone: "warn", label: "Command expired" },
});
