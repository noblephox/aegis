import type { Metadata } from "next";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";
import { orNull } from "@/lib/server-api";

export const metadata: Metadata = { title: "New project" };
export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  const [status, groupsData, servers, names] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.groupsList(),
    orNull(serverAegisApi.serversList()),
    orNull(serverAegisApi.domainsList("names")),
  ]);
  const operator = await getOperatorContext(status);
  return (
    <ProjectFormScreen
      serverDomain={status.domain}
      panelId={status.panel_project_id}
      ssoEnabled={status.sso.enabled}
      availableGroups={groupsData.groups}
      servers={servers?.servers.map((s) => s.name)}
      names={names}
      operator={operator}
    />
  );
}
