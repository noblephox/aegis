import { cache } from "react";
import type { Metadata } from "next";

import { DomainDetailScreen } from "@/app/(panel)/_components/domain-detail-screen";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { orNotFound } from "@/lib/server-api";

export const dynamic = "force-dynamic";

/** Once per request, for the title and the page. */
const loadDomain = cache((name: string) =>
  orNotFound(serverAegisApi.domainGet(name)),
);

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { domain } = await loadDomain((await params).name);
  return { title: domain.name };
}

export default async function DomainPage({ params }: Props) {
  const [data, projects] = await Promise.all([
    loadDomain((await params).name),
    serverAegisApi.projectsList(),
  ]);
  return (
    <DomainDetailScreen
      key={data.domain.name}
      initial={data}
      projectIds={Object.fromEntries(
        projects.managed.map((p) => [p.name, p.id]),
      )}
    />
  );
}
