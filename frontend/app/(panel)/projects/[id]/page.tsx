import { cache } from "react";
import type { Metadata } from "next";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";
import { orNotFound } from "@/lib/server-api";

export const dynamic = "force-dynamic";

const getProject = cache((id: string) => serverAegisApi.projectGet(id, false));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const name = await getProject(id).then(
    (res) => res.project.name,
    () => "Not found",
  );
  return { title: name };
}

export default async function EditProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [status, res, groupsData] = await Promise.all([
    serverAegisApi.status(),
    orNotFound(getProject(id)),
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
      initial={res.project}
    />
  );
}
