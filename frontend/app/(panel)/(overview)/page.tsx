import type { Metadata } from "next";

import { OverviewScreen } from "@/app/(panel)/_components/overview-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const [status, usersData, projectsData] = await Promise.all([
    serverAegisApi.status(),
    serverAegisApi.usersList(),
    serverAegisApi.projectsList(),
  ]);
  return (
    <OverviewScreen
      initial={status}
      initialUsers={usersData.users}
      initialProjects={projectsData.managed}
    />
  );
}
