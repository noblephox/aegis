import type { Metadata } from "next";

import { SettingsScreen } from "@/app/(panel)/_components/settings-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [status, logPolicy] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.logsPolicyGet(),
  ]);
  return (
    <SettingsScreen
      domain={status.domain}
      initialSSO={status.sso}
      initialLogs={logPolicy}
    />
  );
}
