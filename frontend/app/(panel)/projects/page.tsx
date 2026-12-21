import type { Metadata } from "next";

import { ProjectsScreen } from "@/app/(panel)/_components/projects-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"

export const metadata: Metadata = { title: "Projects" };
export const dynamic = "force-dynamic"

export default async function ProjectsPage() {
  const data = await serverAegisApi.projectsList()
  return <ProjectsScreen initialManaged={data.managed} initialExternal={data.external} />
}
