import type { Metadata } from "next";

import { SettingsScreen } from "@/app/(panel)/_components/settings-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { ApiError } from "@/lib/api";
import { parseAuthMethod } from "@/lib/lockout";
import { getOperatorContext } from "@/lib/operator-context";
import { getAuthMethod } from "@/lib/operator";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [status, logPolicy, method, addresses] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.logsPolicyGet(),
    getAuthMethod(),
    // A daemon older than this panel does not have them. Any other failure is one.
    serverAegisApi.addressesGet(true).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }),
  ]);
  return (
    <SettingsScreen
      domain={status.domain}
      method={parseAuthMethod(method)}
      operator={await getOperatorContext(status)}
      caKeys={status.ca_keys}
      initialSSO={status.sso}
      initialLogs={logPolicy}
      initialAddresses={addresses}
    />
  );
}
