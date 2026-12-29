import type { Metadata } from "next";

import { ServersScreen } from "@/app/(panel)/_components/servers-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Servers" };
export const dynamic = "force-dynamic";

export default async function ServersPage() {
  const [data, projects] = await Promise.all([
    serverAegisApi.serversList(),
    serverAegisApi.projectsList(),
  ]);
  return <ServersScreen initial={data} projects={projects.managed} />;
}
