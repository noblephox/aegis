import { TokensScreen } from "@/app/(panel)/_components/tokens-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { withReadTime } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function TokensPage() {
  const { data, at } = await withReadTime(serverAegisApi.tokens())
  return <TokensScreen initial={data.tokens} initialAt={at} />
}
