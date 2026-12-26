import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { LoginScreen } from "@/components/kit/login-screen";
import { kitConfig } from "@/kit.config";
import {
  buildLoginUrl,
  getAuthConfig,
  isAbsoluteHttpUrl,
  safeReturnUrl,
} from "@/lib/auth";
import { getAuthMethod, getOperator } from "@/lib/operator";
import { fromProxy } from "@/lib/proxy-trust";

export const metadata: Metadata = {
  title: "Sign in",
};

/**
 * The SSO portal's `/login` (Aegis runs this app with `AUTH_MODE=proxy` and
 * `AUTH_SCOPE=.<domain>`), kept from Ashy's built-in route:
 *
 * - In `public` and `headers` modes: returns 404 (no login page).
 * - In `proxy` mode pointing at an external SSO portal (`AUTH_LOGIN_URL=https://auth.domain.com/login`):
 *   redirects to the portal with the validated `next` return URL.
 * - In `proxy` mode with local `/login`: renders `<LoginScreen>` posting to `AUTH_LOGIN_ENDPOINT`.
 */
function publicOriginFrom(incoming: Headers): string | null {
  const trusted = fromProxy(incoming);
  const forwardedHost = trusted
    ? (incoming.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "")
    : "";
  const host =
    forwardedHost || (incoming.get("host")?.split(",")[0]?.trim() ?? "");
  if (!host || /[\s/\\@?]/.test(host)) return null;

  const lowerHost = host.toLowerCase();
  const rawProto = trusted ? (incoming.get("x-forwarded-proto") ?? "") : "";
  const firstProto = rawProto.split(",")[0]?.trim().toLowerCase();
  let proto: "http" | "https";
  if (firstProto) {
    if (firstProto !== "http" && firstProto !== "https") return null;
    proto = firstProto;
  } else if (
    lowerHost === "localhost" ||
    lowerHost.startsWith("localhost:") ||
    lowerHost === "127.0.0.1" ||
    lowerHost.startsWith("127.0.0.1:") ||
    lowerHost === "[::1]" ||
    lowerHost.startsWith("[::1]:")
  ) {
    proto = "http";
  } else {
    proto = "https";
  }

  try {
    const parsed = new URL(`${proto}://${host}`);
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    const expectedHost = lowerHost.replace(
      proto === "https" ? /:443$/ : /:80$/,
      "",
    );
    if (parsed.host.toLowerCase() !== expectedHost) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[];
    expired?: string | string[];
  }>;
}) {
  const auth = getAuthConfig();
  if (auth.mode !== "proxy") notFound();

  const params = await searchParams;
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const expired =
    (Array.isArray(params.expired) ? params.expired[0] : params.expired) ===
    "1";

  if (isAbsoluteHttpUrl(auth.loginUrl)) {
    let portalOrigin: string | undefined;
    let portalPathname: string | undefined;
    try {
      const portal = new URL(auth.loginUrl);
      portalOrigin = portal.origin;
      portalPathname = portal.pathname;
    } catch {
      portalOrigin = undefined;
      portalPathname = undefined;
    }
    const safePath = safeReturnUrl(rawNext, {
      fallback: "/",
      scope: auth.scope,
      avoidPathname: portalPathname ?? "/login",
      avoidOrigin: portalOrigin,
    });
    let target = safePath;
    if (safePath.startsWith("/")) {
      const origin = publicOriginFrom(await headers());
      if (origin) {
        const candidate = new URL(safePath, origin).toString();
        target = auth.scope
          ? safeReturnUrl(candidate, { fallback: safePath, scope: auth.scope })
          : candidate;
      }
    }
    redirect(buildLoginUrl(auth.loginUrl, target, { expired }));
  }

  const selfOrigin = publicOriginFrom(await headers()) ?? undefined;
  const safeNext = safeReturnUrl(rawNext, {
    fallback: "/",
    scope: auth.scope,
    avoidPathname: "/login",
    avoidOrigin: selfOrigin,
  });

  // Already signed in (Caddy's session check sent the identity): go straight
  // on to where the visitor was headed, or to the account card.
  const [user, method] = await Promise.all([getOperator(), getAuthMethod()]);
  if (user && method === "sso") redirect(safeNext);

  return (
    <>
      <noscript>
        <p className="border-b px-4 py-3 text-center text-sm">
          Signing in needs JavaScript. Turn it on, then reload this page.
        </p>
      </noscript>
      <LoginScreen
        product={kitConfig.productName}
        logo={kitConfig.logo}
        endpoint={auth.loginEndpoint}
        allowCrossOrigin={auth.allowCrossOrigin}
        scope={auth.scope}
        next={safeNext}
        notice={
          expired
            ? {
                title: "Session expired",
                description: "Sign in again to continue.",
              }
            : null
        }
      />
    </>
  );
}
