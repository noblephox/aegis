"use client"

import * as React from "react"
import { LogOutIcon, UserRoundIcon } from "lucide-react"

import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { CutText } from "@/components/kit/cut-text"
import { askBeforeLeaving } from "@/components/kit/leave-guard"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useOptionalSidebar } from "@/components/ui/sidebar"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { describeError } from "@/lib/api"
import { DEFAULT_OPERATOR_NAME } from "@/lib/ashy-meta"
import {
  DEFAULT_LOGIN_URL,
  safeLoginUrl,
  submitLogout,
  type AfterLogout,
} from "@/lib/auth"
import { cn } from "@/lib/utils"

function initialsFor(name: string): string {
  const parts = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/**
 * Sidebar footer identity badge (lib/operator.ts).
 *
 * - In `headers` mode (no `onLogout`): display only, showing the authenticated
 *   username from `X-Forwarded-User` (or `"Anonymous"` when absent).
 * - In `proxy` / SSO mode (`onLogout` passed): opens a compact account menu
 *   with a Sign out action (and optional `ConfirmDialog` confirmation). A form
 *   with changes asks first, as before every other way out of it.
 */
export function OperatorBadge({
  name,
  detail,
  avatar: avatarSrc,
  onLogout,
  logoutEndpoint,
  allowCrossOrigin = false,
  loginUrl,
  afterLogout = "login",
  confirmLogout,
  logoutScope,
  logoutProduct = "this panel",
}: {
  name?: string | null
  /** Second line: optional panel or session context (e.g. "Production"). */
  detail?: string
  /** Optional avatar image URL; falls back to initials (or user icon for Anonymous). */
  avatar?: string
  /** Custom logout handler; overrides `logoutEndpoint`. */
  onLogout?: () => Promise<void> | void
  /** Upstream logout endpoint (`POST`, e.g. `"/_auth/logout"`) for `proxy` / SSO flows. */
  logoutEndpoint?: string
  /** Allow calling an absolute cross-origin `https://` `logoutEndpoint` (default `false`). */
  allowCrossOrigin?: boolean
  /** Destination after `logoutEndpoint` succeeds (default `"/login"`). */
  loginUrl?: string
  /**
   * After `logoutEndpoint` succeeds: go to `loginUrl` (`"login"`, default), or
   * reload so the auth proxy sends the signed-out browser to its own login
   * page (`"reload"`; see `signOutFor()` in lib/auth.ts).
   */
  afterLogout?: AfterLogout
  /** Ask for confirmation via `ConfirmDialog` before signing out (defaults to `true` when `logoutScope` is set, else `false`). */
  confirmLogout?: boolean
  /** Optional SSO scope label (e.g. `"*.domain.com"`); switches copy to "Sign out everywhere". */
  logoutScope?: string
  /** Panel name shown in the confirmation dialog title (`"Sign out of <logoutProduct>?"`). */
  logoutProduct?: string
}) {
  const displayName = name?.trim() || DEFAULT_OPERATOR_NAME
  const isAnonymous = displayName === DEFAULT_OPERATOR_NAME
  const sidebar = useOptionalSidebar()
  const isCollapsed = Boolean(
    sidebar && sidebar.state === "collapsed" && !sidebar.isMobile
  )
  const tooltipDisabled = !isCollapsed
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [loggingOut, setLoggingOut] = React.useState(false)
  const loggingOutRef = React.useRef(false)
  const triggerRef = React.useRef<HTMLButtonElement>(null)

  const avatar = (
    <Avatar className="shrink-0 rounded-full after:rounded-full">
      {avatarSrc ? <AvatarImage src={avatarSrc} alt="" /> : null}
      <AvatarFallback className="rounded-full bg-label text-xs font-medium text-label-fg">
        {isAnonymous ? (
          <UserRoundIcon className="size-4" aria-hidden />
        ) : (
          initialsFor(displayName)
        )}
      </AvatarFallback>
    </Avatar>
  )

  const label = (
    <span
      data-slot="operator-label"
      className="grid min-w-0 flex-1 transition-opacity delay-100 duration-100 ease-out group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:w-0 group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:overflow-clip group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-100"
    >
      {/* pb-0.5 -mb-0.5: room for the tail of a g, which leading-4 cuts off. */}
      <CutText className="-mb-0.5 pb-0.5 text-sm leading-4 font-medium group-data-[collapsible=icon]:text-clip!">
        {displayName}
      </CutText>
      {detail ? (
        <CutText className="text-xs leading-4 text-muted-foreground group-data-[collapsible=icon]:text-clip!">
          {detail}
        </CutText>
      ) : null}
    </span>
  )

  const resolvedLogout = React.useMemo(() => {
    if (onLogout) return onLogout
    if (!logoutEndpoint) return undefined
    return async () => {
      await submitLogout(logoutEndpoint, { allowCrossOrigin })
      if (afterLogout === "reload") {
        window.location.reload()
        return
      }
      window.location.replace(safeLoginUrl(loginUrl, DEFAULT_LOGIN_URL))
    }
  }, [onLogout, logoutEndpoint, allowCrossOrigin, loginUrl, afterLogout])

  if (!resolvedLogout) {
    return (
      <Tooltip disabled={tooltipDisabled}>
        <TooltipTrigger
          render={
            // As high as the account button that may replace it, folded too.
            <div className="flex min-h-9 min-w-0 items-center gap-2.5 overflow-clip rounded-lg group-data-[collapsible=icon]:gap-0">
              {avatar}
              {label}
            </div>
          }
        />
        <TooltipContent side="right" align="center">
          {detail ? `${displayName} · ${detail}` : displayName}
        </TooltipContent>
      </Tooltip>
    )
  }

  const shouldConfirm = confirmLogout ?? Boolean(logoutScope)
  const logoutLabel = logoutScope ? "Sign out everywhere" : "Sign out"
  const handleSignOutClick = () => {
    // One question, not two: a changed form's own confirms the way out as well.
    // Only what a scope ends elsewhere is said first.
    const saidFirst = shouldConfirm && logoutScope
    if (!saidFirst && askBeforeLeaving(resolvedLogout)) return
    if (shouldConfirm) {
      setConfirmOpen(true)
      return
    }
    if (loggingOutRef.current) return
    loggingOutRef.current = true
    setLoggingOut(true)
    void (async () => {
      try {
        await resolvedLogout()
      } catch (err) {
        toast.add({
          title: "Could not sign out",
          description: describeError(err),
          type: "error",
        })
      } finally {
        loggingOutRef.current = false
        setLoggingOut(false)
      }
    })()
  }

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip disabled={tooltipDisabled || menuOpen}>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <button
                    ref={triggerRef}
                    type="button"
                    aria-label={`Account menu (${displayName})`}
                    className={cn(
                      "flex min-h-8 min-w-0 cursor-pointer items-center gap-2.5 overflow-clip rounded-lg text-left transition-colors duration-150 outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                      // It takes 36px of the foot, open and in the rail: the
                      // picture never moves up or down.
                      "-mx-2 -my-1.5 w-[calc(100%+1rem)] p-2 group-data-[collapsible=icon]:mx-0 group-data-[collapsible=icon]:my-0.5 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:w-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:p-0"
                    )}
                  >
                    {avatar}
                    {label}
                  </button>
                }
              />
            }
          />
          <TooltipContent side="right" align="center">
            {detail ? `${displayName} · ${detail}` : displayName}
          </TooltipContent>
        </Tooltip>

        <DropdownMenuContent
          side={isCollapsed ? "right" : "top"}
          align={isCollapsed ? "end" : "start"}
          className="w-56"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="grid gap-0.5 font-normal">
              <span className="truncate font-medium text-foreground">
                {displayName}
              </span>
              {logoutScope || detail ? (
                <span className="truncate text-xs text-muted-foreground">
                  {logoutScope ? `Session · ${logoutScope}` : detail}
                </span>
              ) : null}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={loggingOut}
            onClick={handleSignOutClick}
          >
            <LogOutIcon aria-hidden />
            {logoutLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {shouldConfirm ? (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          destructive={Boolean(logoutScope)}
          title={
            logoutScope
              ? `Sign out of ${logoutScope}?`
              : `Sign out of ${logoutProduct}?`
          }
          description={
            logoutScope
              ? `This ends your active session across every panel under ${logoutScope}.`
              : "You will need to sign in again to access this panel."
          }
          action={logoutLabel}
          onConfirm={() => {
            if (!askBeforeLeaving(resolvedLogout)) return resolvedLogout()
          }}
          returnFocus={() => triggerRef.current}
        />
      ) : null}
    </>
  )
}
