import { UsersScreen } from "@/app/(panel)/_components/users-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { withReadTime } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function UsersPage() {
  const { data, at } = await withReadTime(serverAegisApi.users())
  return <UsersScreen initial={data.users} initialAt={at} />
}
