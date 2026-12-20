import { notFound } from "next/navigation";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";

export const dynamic = "force-dynamic";

export default async function EditProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [status, res, groupsData] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.projectGet(id, false).catch(() => null),
    serverAegisApi.groupsList(),
  ]);
  if (!res?.project) notFound();
  const operator = await getOperatorContext(status);
  return (
    <ProjectFormScreen
      serverDomain={status.domain}
      ssoEnabled={status.sso.enabled}
      availableGroups={groupsData.groups}
      operator={operator}
      initial={res.project}
    />
  );
}
