import type { Metadata } from "next";

import { AuditScreen } from "@/app/(panel)/_components/audit-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Audit log" };
export const dynamic = "force-dynamic";

export default async function AuditPage() {
  const [auditData, eventsData] = await Promise.all([
    serverAegisApi.auditList({ limit: 200 }),
    serverAegisApi.logsEvents({ limit: 200 }),
  ]);
  return (
    <AuditScreen
      initialAudit={auditData.entries}
      initialEvents={eventsData.events}
    />
  );
}
