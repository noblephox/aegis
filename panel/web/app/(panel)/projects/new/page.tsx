import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"

export const dynamic = "force-dynamic"

export default async function NewProjectPage() {
  const [projectsRes, usersRes, tokensRes] = await Promise.all([
    serverAegisApi.projects(),
    serverAegisApi.users(),
    serverAegisApi.tokens(),
  ])
  return (
    <ProjectFormScreen
      baseDomain={projectsRes.domain}
      users={usersRes.users}
      tokens={tokensRes.tokens}
    />
  )
}
