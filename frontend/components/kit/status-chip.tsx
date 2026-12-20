"use client"

import { useRef } from "react"
import { usePathname } from "next/navigation"
import { ChevronDownIcon } from "lucide-react"

import { TONE_DOT, type Tone } from "@/components/kit/status-badge"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useMinimumBusy } from "@/hooks/use-pending-phase"
import { MIN_ACTION_MS } from "@/lib/min-duration"
import { dismissShellOverlays } from "@/lib/shortcuts"
import { cn } from "@/lib/utils"

/**
 * A header status chip (AppShell `actions`): a dot in the state's tone, a
 * one-word state ("Synced", "Degraded"), an optional detail from sm ("12
 * min ago"), and a popover with the details and actions. Outline with a
 * chevron: it opens something, so it never passes for a plain label.
 *
 *   <StatusChip tone="ok" label="Synced" detail="4m ago"
 *     title="Catalogue sync" description="Re-read every hour."
 *     actions={<Button size="sm" variant="outline">Sync now</Button>}>
 *     <p className="text-xs">...</p>
 *   </StatusChip>
 */
export function StatusChip({
  tone,
  label,
  detail,
  busy = false,
  accessibleLabel,
  title,
  description,
  actions,
  children,
  open,
  onOpenChange,
}: {
  tone: Tone
  /** The state in a word or two; phones show only this. */
  label: string
  /** Joins the label from sm: a time, a step "2/5". */
  detail?: React.ReactNode
  /** In progress: a spinner instead of the dot. */
  busy?: boolean
  /** The trigger's full name; default "<label>. Open details." */
  accessibleLabel?: string
  /** The popover's heading. */
  title: string
  description?: React.ReactNode
  /** The popover's bottom row (buttons, a LinkButton). */
  actions?: React.ReactNode
  /** The popover's body. */
  children?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const showBusy = useMinimumBusy(busy, MIN_ACTION_MS)
  const pathname = usePathname()
  const prevPathRef = useRef(pathname)
  useIsomorphicLayoutEffect(() => {
    if (prevPathRef.current === pathname) return
    prevPathRef.current = pathname
    if (pathname !== null) dismissShellOverlays("route")
  }, [pathname])

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          // Header height (32px), like the notifications bell.
          <Button
            variant="outline"
            size="default"
            className="px-2 text-muted-foreground"
            aria-label={accessibleLabel ?? `${label}. Open details.`}
          />
        }
      >
        <span
          aria-hidden
          className="inline-grid size-3.5 shrink-0 place-items-center"
        >
          <span
            className={cn(
              "col-start-1 row-start-1 size-2 rounded-full transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              TONE_DOT[tone],
              showBusy ? "opacity-0" : "opacity-100"
            )}
          />
          <Spinner
            aria-hidden="true"
            role={undefined}
            aria-label={undefined}
            className={cn(
              "col-start-1 row-start-1 size-3.5 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              showBusy ? "opacity-100" : "opacity-0",
              !showBusy && "animate-none"
            )}
          />
        </span>
        <span className="text-sm">
          {label}
          {detail ? (
            <span className="tabular-nums max-sm:hidden"> {detail}</span>
          ) : null}
        </span>
        <ChevronDownIcon
          className="hidden size-4 shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-aria-expanded/button:rotate-180 group-data-popup-open/button:rotate-180 sm:block"
          aria-hidden
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        // One header popover width: 24rem, 16px from the screen edges on phones.
        className="w-[min(24rem,calc(100vw-2rem))]"
      >
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          {description ? (
            <PopoverDescription>{description}</PopoverDescription>
          ) : null}
        </PopoverHeader>
        {children}
        {actions ? (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {actions}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
