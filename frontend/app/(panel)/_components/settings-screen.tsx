"use client";

import { useState } from "react";

import { SettingsAddressesCard } from "@/app/(panel)/_components/settings-addresses-card";
import { SettingsBackupCard } from "@/app/(panel)/_components/settings-backup-card";
import { SettingsCACard } from "@/app/(panel)/_components/settings-ca-card";
import { SettingsLogsCard } from "@/app/(panel)/_components/settings-logs-card";
import { SettingsSSOCard } from "@/app/(panel)/_components/settings-sso-card";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { CardStack } from "@/components/kit/layout";
import { PageHeader } from "@/components/kit/page-header";
import type {
  Addresses,
  CAKey,
  LogPolicyResponse,
  SSOConfig,
} from "@/lib/aegis-api";
import type { AuthMethod, OperatorContext } from "@/lib/lockout";

export function SettingsScreen({
  domain,
  method,
  operator,
  caKeys,
  initialSSO,
  initialLogs,
  initialAddresses = null,
}: {
  domain: string;
  /** How the operator signed in. */
  method: AuthMethod | null;
  operator: OperatorContext | null;
  caKeys: CAKey[];
  initialSSO: SSOConfig;
  initialLogs: LogPolicyResponse;
  initialAddresses?: Addresses | null;
}) {
  // Unsaved text of each card, by its fields' names.
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const report = (card: string) => (labels: string[]) =>
    setEdits((all) => ({ ...all, [card]: labels }));
  const changes = Object.values(edits).flat();
  const guard = useLeaveGuard(changes.length > 0);

  return (
    <>
      <PageHeader title="Settings" />

      <CardStack>
        {initialAddresses ? (
          <SettingsAddressesCard
            initial={initialAddresses}
            onEdits={report("addresses")}
          />
        ) : null}
        <div className="grid grid-cols-1 gap-(--card-gap) *:min-w-0 lg:grid-cols-2">
          <SettingsSSOCard
            domain={domain}
            method={method}
            initial={initialSSO}
            onEdits={report("sso")}
          />
          <SettingsBackupCard onEdits={report("backup")} />
          <SettingsLogsCard initial={initialLogs} onEdits={report("logs")} />
          <SettingsCACard
            domain={domain}
            initial={caKeys}
            operator={operator}
          />
        </div>
      </CardStack>

      <LeaveGuardDialog guard={guard} changes={changes} />
    </>
  );
}
