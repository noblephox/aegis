import type { Metadata } from "next";

import { AuditScreen } from "@/app/(panel)/_components/audit-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Logs" };
export const dynamic = "force-dynamic";

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ of?: string | string[] }>;
}) {
  const { of } = await searchParams;
  const target = typeof of === "string" ? of : "";
  const [auditData, eventsData] = await Promise.all([
    serverAegisApi.auditList({ limit: 200, of: target }),
    serverAegisApi.logsEvents({ limit: 200 }),
  ]);
  return (
    <AuditScreen
      initialOf={target}
      initialAudit={auditData.entries}
      initialEvents={eventsData.events}
    />
  );
}
