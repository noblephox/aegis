import { cookies } from "next/headers";
import {
  ActivityIcon,
  AtSignIcon,
  GlobeIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react";

import { CaddyWaiting } from "@/app/(panel)/_components/caddy-waiting";
import { PanelCommands } from "@/app/(panel)/_components/panel-commands";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AppShell, type NavGroup } from "@/components/kit/app-shell";
import { AshyProvider } from "@/components/kit/ashy-context";
import { AshyBreadcrumb } from "@/components/kit/crumbs";
import { OperatorBadge } from "@/components/kit/operator";
import { serverAegisApi } from "@/lib/aegis-server-api";
import { kitConfig } from "@/kit.config";
import { getAuthConfig, signOutFor } from "@/lib/auth";
import { getAuthMethod, getOperatorName } from "@/lib/operator";
import { orNull } from "@/lib/server-api";

export const dynamic = "force-dynamic";

const NAV: NavGroup[] = [
  {
    label: "Panel",
    items: [
      {
        href: "/",
        label: "Overview",
        icon: <LayoutDashboardIcon aria-hidden />,
      },
    ],
  },
  {
    label: "Sites",
    items: [
      {
        href: "/projects",
        label: "Projects",
        icon: <GlobeIcon aria-hidden />,
      },
      {
        href: "/domains",
        label: "Domains",
        icon: <AtSignIcon aria-hidden />,
      },
      {
        href: "/servers",
        label: "Servers",
        icon: <ServerIcon aria-hidden />,
      },
    ],
  },
  {
    label: "Access",
    items: [
      {
        href: "/users",
        label: "Users",
        icon: <UsersIcon aria-hidden />,
      },
      {
        href: "/groups",
        label: "Groups",
        icon: <LayersIcon aria-hidden />,
      },
    ],
  },
  {
    label: "System",
    items: [
      {
        href: "/audit",
        label: "Logs",
        icon: <ActivityIcon aria-hidden />,
      },
      {
        href: "/settings",
        label: "Settings",
        icon: <SettingsIcon aria-hidden />,
      },
    ],
  },
];

const CRUMBS: Record<string, string> = {
  projects: "Projects",
  domains: "Domains",
  servers: "Servers",
  users: "Users",
  groups: "Groups",
  audit: "Logs",
  settings: "Settings",
  new: "New",
};

/** How the operator signed in, for the footer's second line. */
const METHOD_LABEL: Record<string, string> = {
  mtls: "mTLS",
  sso: "SSO",
  basic: "Basic",
  token: "token",
};

export default async function PanelLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const sidebarState = cookieStore.get("sidebar_state")?.value;
  const defaultOpen =
    sidebarState === undefined ? true : sidebarState === "true";

  const auth = getAuthConfig();
  const operator = auth.mode === "public" ? null : await getOperatorName();
  const method = auth.mode === "public" ? null : await getAuthMethod();
  const signOut = signOutFor(auth, method);
  const older = (await orNull(serverAegisApi.ssoGet()))?.older;

  return (
    <AshyProvider now={new Date().toISOString()} auth={{ ...auth, method }}>
      <AppShell
        product={kitConfig.productName}
        icon={ShieldCheckIcon}
        logo={kitConfig.logo}
        home="/"
        nav={NAV}
        defaultOpen={defaultOpen}
        commandPalette
        crumbs={CRUMBS}
        breadcrumb={<AshyBreadcrumb groups={NAV} home="/" labels={CRUMBS} />}
        footer={
          auth.mode === "public" ? undefined : (
            <OperatorBadge
              name={operator ?? "Anonymous"}
              detail={METHOD_LABEL[method ?? ""] ?? "proxy"}
              logoutEndpoint={signOut?.logoutEndpoint}
              allowCrossOrigin={signOut?.allowCrossOrigin}
              loginUrl={signOut?.loginUrl}
              afterLogout={signOut?.afterLogout}
              logoutScope={signOut?.scope}
              logoutProduct={kitConfig.productName}
              confirmLogout={signOut?.confirmLogout}
            />
          )
        }
      >
        {older ? (
          <Alert variant="info">
            <ServerIcon aria-hidden />
            <AlertTitle>
              This panel is newer than Aegis on this server
            </AlertTitle>
            <AlertDescription>
              Some changes are refused until both are up to date. To update
              Aegis, run its installer on the server again.
            </AlertDescription>
          </Alert>
        ) : null}
        {children}
        <CaddyWaiting />
        <PanelCommands />
      </AppShell>
    </AshyProvider>
  );
}
