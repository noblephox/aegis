import { notFound } from "next/navigation";

import { UserDetailScreen } from "@/app/(panel)/_components/user-detail-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";

export const dynamic = "force-dynamic";

export default async function UserDetailPage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const [data, groupsData, operator] = await Promise.all([
    serverAegisApi.userGet(username).catch(() => null),
    serverAegisApi.groupsList(),
    getOperatorContext(),
  ]);
  if (!data?.user) notFound();
  return (
    <UserDetailScreen
      initialUser={data.user}
      initialSessions={data.sessions}
      availableGroups={groupsData.groups}
      operator={operator}
    />
  );
}
