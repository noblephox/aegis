"use client";

import * as React from "react";
import { LogOutIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { ApiError } from "@/lib/api";
import { submitLogout } from "@/lib/auth";

/**
 * Shown on the portal's home page to a signed-in visitor: who they are, and
 * the one place apps without their own Sign out can send people to.
 */
export function SignedInCard({
  username,
  logoutEndpoint,
  allowCrossOrigin,
}: {
  username: string;
  logoutEndpoint?: string;
  allowCrossOrigin?: boolean;
}) {
  const [error, setError] = React.useState<string | null>(null);

  async function signOut() {
    setError(null);
    try {
      await submitLogout(logoutEndpoint, { allowCrossOrigin });
      window.location.replace("/login");
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not sign out. Try again.",
      );
    }
  }

  return (
    <Card>
      <CardContent className="grid gap-4">
        <p className="text-center text-sm text-muted-foreground">
          Signed in as{" "}
          <span className="font-medium text-foreground" translate="no">
            {username}
          </span>
        </p>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <ActionButton
          variant="outline"
          className="w-full"
          icon={<LogOutIcon aria-hidden />}
          onAction={signOut}
        >
          Sign out everywhere
        </ActionButton>
      </CardContent>
    </Card>
  );
}
