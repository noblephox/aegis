import type { Metadata } from "next";
import Link from "next/link";
import { UsersIcon } from "lucide-react";

import { NotFoundCrumb } from "@/components/kit/crumbs";
import { EmptyState } from "@/components/kit/states";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "User not found" };

export default function UserNotFound() {
  return (
    <>
      <NotFoundCrumb />
      <EmptyState
        icon={UsersIcon}
        title="User not found"
        titleAs="h1"
        description="Nobody has this name. The user may have been deleted."
        action={
          <Button
            variant="outline"
            render={<Link href="/users" />}
            nativeButton={false}
          >
            Back to users
          </Button>
        }
      />
    </>
  );
}
