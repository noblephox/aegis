import type { Metadata } from "next";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";

export const metadata: Metadata = { title: "New project" };
export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  const [status, groupsData] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.groupsList(),
  ]);
  const operator = await getOperatorContext(status);
  return (
    <ProjectFormScreen
      serverDomain={status.domain}
      panelDomain={status.panel_domain}
      ssoEnabled={status.sso.enabled}
      availableGroups={groupsData.groups}
      operator={operator}
    />
  );
}
