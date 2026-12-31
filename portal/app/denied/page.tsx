import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { AuthFrame } from "@/components/kit/auth-frame";
import { SignedInCard } from "@/app/_components/signed-in-card";
import {
  buildLoginUrl,
  getAuthConfig,
  returnHostOf,
  safeReturnUrl,
} from "@/lib/auth";
import { getAuthMethod, getOperator } from "@/lib/operator";
import { ownPath, publicOriginFrom } from "@/lib/public-origin";

export const metadata: Metadata = {
  title: "No access",
};

/**
 * Where the daemon sends a signed-in person whose groups do not open the site
 * in `next`. It never goes to that site by itself: the daemon would send the
 * browser straight back here.
 */
export default async function DeniedPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; page?: string | string[] }>;
}) {
  const auth = getAuthConfig();
  const params = await searchParams;
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const next = ownPath(
    safeReturnUrl(rawNext, { fallback: "", scope: auth.scope }),
    publicOriginFrom(await headers()),
  );
  // The site has rules for single paths: its other pages may open.
  const onePage = params.page === "1";
  // Only a full address on the server's own domain has a host to name.
  const host = returnHostOf(next);
  // A site on another domain is reached through the handoff, which names none.
  const onward = host || next.startsWith("/_auth/handoff?");
  const loginUrl = buildLoginUrl("/login", onward ? next : "");

  const [user, method] = await Promise.all([getOperator(), getAuthMethod()]);
  if (!user || method !== "sso") redirect(loginUrl);

  return (
    <AuthFrame>
      <SignedInCard
        username={user}
        logoutEndpoint={auth.logoutEndpoint}
        allowCrossOrigin={auth.allowCrossOrigin}
        loginUrl={loginUrl}
        signOutLabel="Sign in as someone else"
      >
        <p>
          This account cannot open{" "}
          {onePage ? (host ? "that page of " : "that page") : ""}
          {host ? (
            <span className="font-mono text-foreground" translate="no">
              {host}
            </span>
          ) : onePage ? null : (
            "that site"
          )}
          .
        </p>
        <p>An administrator can give it access.</p>
      </SignedInCard>
    </AuthFrame>
  );
}
