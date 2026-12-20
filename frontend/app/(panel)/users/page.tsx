import { UsersScreen } from "@/app/(panel)/_components/users-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const [usersData, groupsData] = await Promise.all([
    serverAegisApi.usersList(),
    serverAegisApi.groupsList(),
  ]);
  return (
    <UsersScreen
      initial={usersData.users}
      availableGroups={groupsData.groups}
    />
  );
}
