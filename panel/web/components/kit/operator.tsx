"use client"

import { UserRoundIcon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { useOptionalSidebar } from "@/components/ui/sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { DEFAULT_OPERATOR_NAME } from "@/lib/ashy-meta"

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
 * Display only: shows the authenticated username from `X-(*-)Auth-Username`
 * headers, falling back to `"Anonymous"` when no header is provided.
 */
export function OperatorBadge({
  name,
  detail,
}: {
  name?: string | null
  /** Second line: optional panel context (e.g. "Production"). */
  detail?: string
}) {
  const displayName = name?.trim() || DEFAULT_OPERATOR_NAME
  const isAnonymous = displayName === DEFAULT_OPERATOR_NAME
  const sidebar = useOptionalSidebar()
  const tooltipDisabled =
    !sidebar || sidebar.state !== "collapsed" || sidebar.isMobile

  return (
    <Tooltip disabled={tooltipDisabled}>
      <TooltipTrigger
        render={
          <div className="flex h-8 min-w-0 items-center gap-2.5 overflow-hidden rounded-md">
            <Avatar className="shrink-0 rounded-lg after:rounded-lg">
              <AvatarFallback className="rounded-lg bg-label text-xs font-medium text-foreground">
                {isAnonymous ? (
                  <UserRoundIcon
                    className="size-4"
                    aria-hidden
                  />
                ) : (
                  initialsFor(displayName)
                )}
              </AvatarFallback>
            </Avatar>
            <span
              data-slot="operator-label"
              className="grid min-w-0 leading-tight transition-opacity delay-75 duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:delay-0 group-data-[collapsible=icon]:duration-75"
            >
              <CutText className="text-sm font-medium group-data-[collapsible=icon]:text-clip!">
                {displayName}
              </CutText>
              {detail ? (
                <CutText className="text-xs text-muted-foreground group-data-[collapsible=icon]:text-clip!">
                  {detail}
                </CutText>
              ) : null}
            </span>
          </div>
        }
      />
      <TooltipContent side="right" align="center">
        {detail ? `${displayName} · ${detail}` : displayName}
      </TooltipContent>
    </Tooltip>
  )
}
