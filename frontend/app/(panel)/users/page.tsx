import type { Metadata } from "next";

import { UsersScreen } from "@/app/(panel)/_components/users-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Users" };
export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const [usersData, groupsData, caData] = await Promise.all([
    serverAegisApi.usersList(),
    serverAegisApi.groupsList(),
    serverAegisApi.caList(),
  ]);
  return (
    <UsersScreen
      initial={usersData.users}
      availableGroups={groupsData.groups}
      initialCAKeys={caData.ca_keys}
    />
  );
}
