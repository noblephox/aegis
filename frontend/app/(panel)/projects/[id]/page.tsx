import { cache } from "react";
import type { Metadata } from "next";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import type { AegisProject, DomainsResponse } from "@/lib/aegis-api";
import { usedNames } from "@/lib/names";
import { getOperatorContext } from "@/lib/operator-context";
import { orNotFound, orNull } from "@/lib/server-api";

export const dynamic = "force-dynamic";

const getProject = cache((id: string) => serverAegisApi.projectGet(id, false));

/**
 * With the DNS of the project's own names, when it was not looked up yet: a
 * warning that comes later moves the form. The look can take seconds, so the
 * page waits only a little for it.
 */
async function withDns(names: DomainsResponse | null, p: AegisProject) {
  const open =
    names &&
    usedNames(names).some(
      (h) => p.domains.includes(h.host) && h.state === "unknown",
    );
  if (!open) return names;
  const late = new Promise<null>((done) => setTimeout(done, 1_500, null));
  const looked = orNull(serverAegisApi.domainsList());
  return (await Promise.race([looked, late])) ?? names;
}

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
  const [status, res, groupsData, servers, names] = await Promise.all([
    serverAegisApi.status(),
    orNotFound(getProject(id)),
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
      names={await withDns(names, res.project)}
      serverList={servers}
      operator={operator}
      initial={res.project}
    />
  );
}
