import { OverviewScreen } from "@/app/(panel)/_components/overview-screen"
import { serverAegisApi } from "@/lib/aegis-server-api"
import { withReadTime } from "@/lib/server-api"

export const dynamic = "force-dynamic"

export default async function OverviewPage() {
  const { data, at } = await withReadTime(serverAegisApi.overview())
  return <OverviewScreen initial={data} initialAt={at} />
}
