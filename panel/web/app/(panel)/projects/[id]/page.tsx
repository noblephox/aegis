import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { orNotFound } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function EditProjectPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [detail, projectsRes, usersRes, tokensRes] = await Promise.all([
    orNotFound(serverAegisApi.project(id)),
    serverAegisApi.projects(),
    serverAegisApi.users(),
    serverAegisApi.tokens(),
  ])
  return (
    <ProjectFormScreen
      baseDomain={projectsRes.domain}
      initial={detail.project}
      initialPreview={detail.caddyfile_preview}
      users={usersRes.users}
      tokens={tokensRes.tokens}
    />
  )
}
