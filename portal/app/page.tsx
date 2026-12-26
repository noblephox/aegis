import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthFrame } from "@/components/kit/auth-frame";
import { SignedInCard } from "@/app/_components/signed-in-card";
import { ashyMeta } from "@/lib/ashy-meta";
import { getAuthConfig } from "@/lib/auth";
import { getAuthMethod, getOperator } from "@/lib/operator";

export const metadata: Metadata = {
  // The layout's title template skips the page in its own segment.
  title: { absolute: `Account · ${ashyMeta.productName}` },
};

/**
 * The portal's home: who is signed in, with Sign out, the place for apps that
 * have none of their own. Caddy's session check (/internal/session) sends
 * X-Forwarded-User for a valid session; without one there is nothing to show
 * but the sign-in form.
 */
export default async function HomePage() {
  const [user, method] = await Promise.all([getOperator(), getAuthMethod()]);
  if (!user || method !== "sso") redirect("/login");
  const auth = getAuthConfig();
  return (
    <AuthFrame>
      <SignedInCard
        username={user}
        logoutEndpoint={auth.logoutEndpoint}
        allowCrossOrigin={auth.allowCrossOrigin}
      >
        <p>Signing out covers every site in this browser.</p>
      </SignedInCard>
    </AuthFrame>
  );
}
