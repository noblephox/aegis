import { UserFormScreen } from "@/app/(panel)/_components/user-form-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { orNotFound } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function EditUserPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const { user } = await orNotFound(serverAegisApi.user(id))
  return <UserFormScreen initial={user} />
}
