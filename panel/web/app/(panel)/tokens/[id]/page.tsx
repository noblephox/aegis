import { TokenFormScreen } from "@/app/(panel)/_components/token-form-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { orNotFound } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function EditTokenPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const { token } = await orNotFound(serverAegisApi.token(id))
  return <TokenFormScreen initial={token} />
}
