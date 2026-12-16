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
  "bg-control group touch-hit relative flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg border border-input px-2.5 py-1 text-left text-sm text-foreground transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none focus-visible:ring-3 focus-visible:ring-halo hover:bg-control-hover"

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
  className,
  contentClassName,
}: {
  summary: React.ReactNode
  /** Muted bits after the summary text (time, flags). */
  meta?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  className?: string
  contentClassName?: string
}) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className={cn("group/disclosure min-w-0", className)}
    >
      {/* Touch: a 40px hit area (`touch-hit`), same look. */}
      <CollapsibleTrigger className="bg-control group/trigger touch-hit relative flex min-h-8 w-full cursor-pointer items-center gap-x-2 gap-y-1 rounded-lg border border-input px-2.5 py-1 text-left text-sm transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none focus-visible:ring-3 focus-visible:ring-halo hover:bg-control-hover">
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="min-w-0">{summary}</span>
          {meta ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {meta}
            </span>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className={cn("pt-2", contentClassName)}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}
