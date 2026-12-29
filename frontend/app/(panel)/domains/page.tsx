import type { Metadata } from "next";

import { DomainsScreen } from "@/app/(panel)/_components/domains-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";

export const metadata: Metadata = { title: "Domains" };
export const dynamic = "force-dynamic";

export default async function DomainsPage() {
  const [data, projects] = await Promise.all([
    serverAegisApi.domainsList(),
    serverAegisApi.projectsList(),
  ]);
  return (
    <DomainsScreen
      initial={data}
      projectIds={Object.fromEntries(
        projects.managed.map((p) => [p.name, p.id]),
      )}
    />
  );
}
