import type { Metadata } from "next";

import { ProjectsScreen } from "@/app/(panel)/_components/projects-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { orNull } from "@/lib/server-api";

export const metadata: Metadata = { title: "Projects" };
export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const [data, names] = await Promise.all([
    serverAegisApi.projectsList(),
    orNull(serverAegisApi.domainsList("names")),
  ]);
  return (
    <ProjectsScreen
      initialManaged={data.managed}
      initialExternal={data.external}
      initialNames={names}
    />
  );
}
