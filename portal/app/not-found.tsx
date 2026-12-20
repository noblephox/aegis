import type { Metadata } from "next";
import Link from "next/link";

import { AuthFrame } from "@/components/kit/auth-frame";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Not found",
};

export default function NotFound() {
  return (
    <AuthFrame>
      <div className="grid gap-4 text-center">
        <p className="text-sm text-muted-foreground">
          There is nothing at this address.
        </p>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href="/login" />}
        >
          Go to sign in
        </Button>
      </div>
    </AuthFrame>
  );
}
