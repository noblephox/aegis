import { UserDetailScreen } from "@/app/(panel)/_components/user-detail-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";
import { orNotFound } from "@/lib/server-api";

export const dynamic = "force-dynamic";

export default async function UserDetailPage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const [data, groupsData, operator] = await Promise.all([
    orNotFound(serverAegisApi.userGet(username)),
    serverAegisApi.groupsList(),
    getOperatorContext(),
  ]);
  return (
    <UserDetailScreen
      initialUser={data.user}
      initialSessions={data.sessions}
      availableGroups={groupsData.groups}
      operator={operator}
    />
  );
}
