import { cache } from "react";
import type { Metadata } from "next";

import { UserDetailScreen } from "@/app/(panel)/_components/user-detail-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { getOperatorContext } from "@/lib/operator-context";
import { orNotFound } from "@/lib/server-api";

export const dynamic = "force-dynamic";

/** Once per request, for the title and the page. */
const loadUser = cache((username: string) =>
  orNotFound(serverAegisApi.userGet(username)),
);

type Props = { params: Promise<{ username: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // A user who is gone has no title here: not-found.tsx has its own.
  const { user } = await loadUser((await params).username);
  return { title: user.username };
}

export default async function UserDetailPage({ params }: Props) {
  const { username } = await params;
  const [data, groupsData, projects, caData, operator] = await Promise.all([
    loadUser(username),
    serverAegisApi.groupsList(),
    serverAegisApi.projectsList(),
    serverAegisApi.caList(),
    getOperatorContext(),
  ]);
  return (
    <UserDetailScreen
      initialUser={data.user}
      initialSessions={data.sessions}
      availableGroups={groupsData.groups}
      projects={projects.managed}
      caKeys={caData.ca_keys}
      operator={operator}
    />
  );
}
