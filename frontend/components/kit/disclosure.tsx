"use client"

import { ChevronRightIcon } from "lucide-react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

/**
 * The disclosure row's look, for a Collapsible trigger or a <button> that
 * shows/hides a block: full width, `min-h-8`, bordered, leading chevron
 * (rotate it 90° when open), hover fill. Same as `Disclosure`'s summary.
 */
export const DISCLOSURE_ROW =
  "bg-control bg-clip-border shadow-control group touch-hit relative flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg border border-input px-2.5 py-1 text-left text-sm font-medium text-foreground transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) not-disabled:not-aria-disabled:hover:bg-control-hover"

/**
 * A disclosure row: a full-width `h-8` bordered row with a leading chevron
 * that rotates 90° as the panel animates open/closed via Base UI Collapsible.
 *
 * <Disclosure summary="15 healthy checks">{list}</Disclosure>
 */
export function Disclosure({
  summary,
  meta,
  children,
  defaultOpen = false,
  open,
  onOpenChange,
  className,
  contentClassName,
}: {
  summary: React.ReactNode
  /** Muted bits after the summary text (time, flags). */
  meta?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  /** Controlled open state (avoids remounting via `key` when toggling from state). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  contentClassName?: string
}) {
  return (
    <Collapsible
      defaultOpen={open === undefined ? defaultOpen : undefined}
      open={open}
      onOpenChange={onOpenChange}
      className={cn("group/disclosure min-w-0", className)}
    >
      {/* Touch: a 40px hit area (`touch-hit`), same look. */}
      <CollapsibleTrigger className={cn(DISCLOSURE_ROW, "group/trigger")}>
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-[color,rotate] duration-200 ease-out group-not-disabled/trigger:group-not-aria-disabled/trigger:group-hover/trigger:text-foreground group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="min-w-0">{summary}</span>
          {meta ? (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              {meta}
            </span>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className={cn("pt-3", contentClassName)}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}
