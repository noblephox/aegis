"use client";

import * as React from "react";
import { LogOutIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { ApiError } from "@/lib/api";
import { submitLogout } from "@/lib/auth";

/**
 * Who is signed in, a line of text, and a button that ends this browser's
 * session and goes on to `loginUrl`. Used by `/` and `/denied`.
 */
export function SignedInCard({
  username,
  logoutEndpoint,
  allowCrossOrigin,
  loginUrl = "/login",
  signOutLabel = "Sign out",
  children,
}: {
  username: string;
  logoutEndpoint?: string;
  allowCrossOrigin?: boolean;
  loginUrl?: string;
  signOutLabel?: string;
  children: React.ReactNode;
}) {
  const [error, setError] = React.useState<string | null>(null);

  async function signOut() {
    setError(null);
    try {
      await submitLogout(logoutEndpoint, { allowCrossOrigin });
      window.location.replace(loginUrl);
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
        <div className="grid gap-2 text-center text-sm wrap-anywhere text-muted-foreground">
          <p>
            Signed in as{" "}
            <span className="font-medium text-foreground" translate="no">
              {username}
            </span>
          </p>
          {children}
        </div>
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
          {signOutLabel}
        </ActionButton>
      </CardContent>
    </Card>
  );
}
