import type { LucideIcon } from "lucide-react"

import { LinkButton } from "@/components/kit/link-button"
import { TONE_CLASS, type Tone } from "@/components/kit/status-badge"
import { num } from "@/lib/format"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/**
 * What happened, newest first: an icon on a line, the event, a 12px line of
 * detail, and when. Five to eight entries in a card; the full history is a
 * list page.
 */
export function ActivityFeed({
  label,
  "aria-label": ariaLabel,
  items,
  cap,
  moreHref,
  moreLabel,
  empty,
  className,
}: {
  /** Names the list for assistive tech. */
  label?: string
  "aria-label"?: string
  items: readonly {
    key: string
    icon: LucideIcon
    title: React.ReactNode
    detail?: React.ReactNode
    /** Already formatted (a `<Time>` or "2h ago"). */
    when?: React.ReactNode
    tone?: Tone
    /** The state in a word ("Warning"), read aloud where the icon is seen. */
    level?: string
  }[]
  /** Maximum entries rendered before slicing. */
  cap?: number
  /** Same-origin link to the full activity view rendered when `items.length > cap`. */
  moreHref?: string
  /** Custom label for the `moreHref` link button. */
  moreLabel?: string
  /** Shown when there are no items. */
  empty?: React.ReactNode
  className?: string
}) {
  if (items.length === 0) return empty ? <>{empty}</> : null
  const safeCap =
    cap !== undefined && Number.isFinite(cap)
      ? Math.max(1, Math.trunc(cap))
      : undefined
  const isCapped = safeCap !== undefined && items.length > safeCap
  const shown = isCapped ? items.slice(0, safeCap) : items
  const safeMore = safeHref(moreHref)

  const list = (
    <ol
      aria-label={ariaLabel ?? label}
      data-slot="activity-feed"
      className={cn("flex flex-col", className)}
    >
      {shown.map((item, index) => (
        <li key={item.key} className="relative flex gap-3 pb-4 last:pb-0">
          {/* The line down to the next entry. */}
          {index < shown.length - 1 ? (
            <span
              aria-hidden
              className="absolute top-7 bottom-0 left-3.5 w-px -translate-x-1/2 bg-border"
            />
          ) : null}
          <span
            data-slot="activity-badge"
            aria-hidden
            className={cn(
              "relative grid size-7 shrink-0 place-items-center rounded-full border",
              TONE_CLASS[item.tone ?? "neutral"]
            )}
          >
            <item.icon className="size-3.5" />
          </span>
          {/* 4px down: the title's 20px line is centred on the 28px icon. */}
          <div className="grid min-w-0 flex-1 gap-0.5 pt-1">
            <div className="flex items-baseline justify-between gap-3">
              <div
                data-slot="activity-title"
                className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]"
              >
                {item.level ? (
                  <span className="sr-only">{item.level}: </span>
                ) : null}
                {item.title}
              </div>
              {item.when ? (
                <div className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {item.when}
                </div>
              ) : null}
            </div>
            {item.detail ? (
              <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {item.detail}
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )

  if (isCapped && safeMore) {
    return (
      <div data-slot="activity-feed-wrap" className="grid gap-3">
        {list}
        <LinkButton
          href={safeMore}
          variant="outline"
          className="w-fit"
        >
          {moreLabel ?? `View all ${num(items.length)}`}
        </LinkButton>
      </div>
    )
  }

  return list
}
