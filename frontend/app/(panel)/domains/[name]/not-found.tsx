import type { Metadata } from "next";
import Link from "next/link";
import { AtSignIcon } from "lucide-react";

import { NotFoundCrumb } from "@/components/kit/crumbs";
import { EmptyState } from "@/components/kit/states";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Domain not found" };

export default function DomainNotFound() {
  return (
    <>
      <NotFoundCrumb />
      <EmptyState
        icon={AtSignIcon}
        title="Domain not found"
        titleAs="h1"
        description="It is not on this server. It may have been removed."
        action={
          <Button
            variant="outline"
            render={<Link href="/domains" />}
            nativeButton={false}
          >
            Back to domains
          </Button>
        }
      />
    </>
  );
}
