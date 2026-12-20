import { GroupsScreen } from "@/app/(panel)/_components/groups-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";

export const dynamic = "force-dynamic";

export default async function GroupsPage() {
  const [data, operator] = await Promise.all([
    serverAegisApi.groupsList(),
    getOperatorContext(),
  ]);
  return <GroupsScreen initial={data.groups} operator={operator} />;
}
