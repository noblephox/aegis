import { cookies } from "next/headers"
import {
  GlobeIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react"

import { AppShell, type NavGroup } from "@/components/kit/app-shell"
import { AshyProvider } from "@/components/kit/ashy-context"
import { AshyBreadcrumb } from "@/components/kit/crumbs"
import { OperatorBadge } from "@/components/kit/operator"
import { getOperatorName } from "@/lib/operator"

export const dynamic = "force-dynamic"

const PANEL_NAV: NavGroup[] = [
  {
    label: "Workspace",
    items: [
      {
        href: "/",
        label: "Overview",
        icon: <LayoutDashboardIcon aria-hidden />,
      },
      {
        href: "/projects",
        label: "Projects",
        icon: <GlobeIcon aria-hidden />,
      },
    ],
  },
  {
    label: "Credentials",
    items: [
      {
        href: "/users",
        label: "Users",
        icon: <UsersIcon aria-hidden />,
      },
      {
        href: "/tokens",
        label: "Tokens",
        icon: <KeyRoundIcon aria-hidden />,
      },
    ],
  },
]

const CRUMBS: Record<string, string> = {
  projects: "Projects",
  users: "Users",
  tokens: "Tokens",
  new: "New project",
}

export default async function PanelLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const cookieStore = await cookies()
  const sidebarState = cookieStore.get("sidebar_state")?.value
  const defaultOpen = sidebarState === undefined ? true : sidebarState === "true"
  const operator = await getOperatorName()
  const now = new Date().toISOString()

  return (
    <AshyProvider now={now}>
      <AppShell
        product="Aegis"
        icon={ShieldCheckIcon}
        home="/"
        nav={PANEL_NAV}
        defaultOpen={defaultOpen}
        commandPalette
        crumbs={CRUMBS}
        breadcrumb={
          <AshyBreadcrumb groups={PANEL_NAV} home="/" labels={CRUMBS} />
        }
        footer={<OperatorBadge name={operator} />}
      >
        {children}
      </AppShell>
    </AshyProvider>
  )
}
