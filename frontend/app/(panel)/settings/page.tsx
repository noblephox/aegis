import type { Metadata } from "next";

import { SettingsScreen } from "@/app/(panel)/_components/settings-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { parseAuthMethod } from "@/lib/lockout";
import { getOperatorContext } from "@/lib/operator-context";
import { getAuthMethod } from "@/lib/operator";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [status, logPolicy, method] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.logsPolicyGet(),
    getAuthMethod(),
  ]);
  return (
    <SettingsScreen
      domain={status.domain}
      method={parseAuthMethod(method)}
      operator={await getOperatorContext(status)}
      caKeys={status.ca_keys}
      initialSSO={status.sso}
      initialLogs={logPolicy}
    />
  );
}
