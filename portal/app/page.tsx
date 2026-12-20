import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthFrame } from "@/components/kit/auth-frame";
import { SignedInCard } from "@/app/_components/signed-in-card";
import { getAuthMethod, getOperator } from "@/lib/operator";

export const metadata: Metadata = {
  title: "Account",
};

/**
 * The portal's home: who is signed in, with Sign out everywhere. Caddy's
 * session check (/internal/session) sends X-Forwarded-User for a valid
 * session; without one there is nothing to show but the sign-in form.
 */
export default async function HomePage() {
  const [user, method] = await Promise.all([getOperator(), getAuthMethod()]);
  if (!user || method !== "sso") redirect("/login");
  return (
    <AuthFrame>
      <SignedInCard username={user} />
    </AuthFrame>
  );
}
