"use client"

import { FactLine } from "@/components/kit/fact-line"
import { titleWhenCut } from "@/components/kit/cut-text"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/**
 * The one shape of a table row on a phone, for a `mobileRow` that says its
 * facts in another way than its columns do (without `mobileRow` the table
 * builds the same row from its columns): the name with its badge at the
 * right, and under them one muted line of facts with a time or a figure at
 * its end.
 *
 *   mobileRow={(run) => (
 *     <PhoneRow
 *       mono
 *       name={run.service}
 *       badge={<StatusBadge look={statusOf(LEVELS, run.level)} />}
 *       facts={[run.key, <Tag mono>{run.region}</Tag>, dur(run.seconds)]}
 *       end={<Time iso={run.at} mode="slot" />}
 *     />
 *   )}
 *
 * Badges belong to the first line; a `Tag` among the facts is plain text.
 */
export function PhoneRow({
  name,
  mono = false,
  wrap = false,
  badge,
  facts,
  end,
  menu,
}: {
  name: React.ReactNode
  /** The name is an identifier (a slug, a service). */
  mono?: boolean
  /** The name is a sentence (an event): up to two lines, the badge beside the first. */
  wrap?: boolean
  /** At the end of the first line: a StatusBadge, a Tag, an amount. */
  badge?: React.ReactNode
  /** The second line, the most important first (`FactLine`). */
  facts?: readonly React.ReactNode[]
  /** At the end of the second line, always whole. */
  end?: React.ReactNode
  /** The row's `RowMenu`. */
  menu?: React.ReactNode
}) {
  return (
    <div data-slot="phone-row" className="flex min-w-0 items-center gap-2">
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-1">
        <div
          className={cn(
            "flex min-w-0 justify-between gap-2",
            wrap ? "items-start" : "items-center"
          )}
        >
          {typeof name === "string" ? (
            <span
              translate={mono ? "no" : undefined}
              data-cut-text={name}
              onPointerEnter={titleWhenCut(name)}
              className={cn(
                "min-w-0 font-medium",
                mono && "font-mono",
                // A long key breaks: whole, it would be cut without dots.
                wrap ? "line-clamp-2 wrap-anywhere" : "truncate"
              )}
            >
              {name}
            </span>
          ) : (
            name
          )}
          {badge ? <div className="flex shrink-0 tabular-nums">{badge}</div> : null}
        </div>
        {facts?.length || end ? (
          <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
            <FactLine facts={facts ?? []} factSlot="phone-fact" />
            {end ? <div className="shrink-0 tabular-nums">{end}</div> : null}
          </div>
        ) : null}
      </div>
      {menu ? (
        // The menu keeps the row at its height (one line: 44px) and sits 8px from the card edge, so its 40px touch area is not clipped.
        <div className="-my-1.5 -mr-1 shrink-0">{menu}</div>
      ) : null}
    </div>
  )
}

const BLANK = "\u00a0"
/** About as long as an event's sentence: one line or two, as the row's width lets it. */
const SENTENCE = "An event told in one sentence of some fifty letters"

/**
 * A `PhoneRow` still loading: the real row with unseen text, so it is as high
 * as the row that replaces it, under two quiet bars. `lines`: 2, or 3 when the
 * name is a sentence that may take two of them (`wrap`).
 */
export function PhoneRowSkeleton({ lines = 2 }: { lines?: number }) {
  const sentence = lines > 2
  return (
    <div aria-hidden="true" data-badge-size="compact" className="relative text-sm leading-5">
      <div className="invisible">
        <PhoneRow
          wrap={sentence}
          name={
            <span className="line-clamp-2 min-w-0 font-medium">
              {sentence ? SENTENCE : BLANK}
            </span>
          }
          badge={<Badge>{sentence ? "Warning" : BLANK}</Badge>}
          facts={lines > 1 ? [BLANK] : undefined}
        />
      </div>
      <Skeleton className="absolute top-0.75 left-0 h-3.5 w-1/2" />
      {lines > 1 ? (
        <Skeleton className="absolute bottom-0.5 left-0 h-3 w-4/5" />
      ) : null}
    </div>
  )
}
