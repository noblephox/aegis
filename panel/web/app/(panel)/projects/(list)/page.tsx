import { ProjectsScreen } from "@/app/(panel)/_components/projects-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { withReadTime } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function ProjectsPage() {
  const { data, at } = await withReadTime(serverAegisApi.projects())
  return <ProjectsScreen initial={data} initialAt={at} />
}
