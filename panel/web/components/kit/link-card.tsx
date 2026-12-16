"use client"

import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import {
  DEFINITION,
  DEFINITION_LABEL,
  DEFINITION_VALUE,
} from "@/components/kit/definition"
import { RowLink } from "@/components/kit/row-link"
import { cn } from "@/lib/utils"

export type LinkCardFact = {
  /** One or two words: "Health", "Open incidents". */
  label: string
  value: React.ReactNode
}

/**
 * A thing that opens, as a card: what a table row is to a table, for a dozen
 * things that read better side by side (in a CardGrid). Drawn like the table
 * and the Facts strip: 14px text, table-size badges and tags, a hairline, and
 * up to four short labelled facts under it. It lights up like a row (hover
 * fill) and draws the row's one focus ring; arrows move between the cards.
 *
 *   <LinkCard
 *     href={`/groups/${group.id}`}
 *     title={group.name}
 *     badge={<StatusBadge look={...} />}
 *     tags={<Tag>EU-WEST</Tag>}
 *     note={`Policy: ${group.policyName}`}
 *     facts={[{ label: "Health", value: "97.2%" }, ...]}
 *   />
 *
 * `children` go under the facts (a ShareBar, a small chart). A card inside a
 * page that opens nothing is a `Card`.
 */
export function LinkCard({
  href,
  title,
  label = `Open ${title}`,
  badge,
  tags,
  note,
  facts = [],
  children,
  className,
}: {
  href: string
  title: string
  /** The link's accessible name; default "Open <title>". */
  label?: string
  /** At the title's right: a StatusBadge. */
  badge?: React.ReactNode
  /** Under the title: a Tag or two. */
  tags?: React.ReactNode
  /** After the tags, muted: "Policy: EU Core SLA". */
  note?: string
  facts?: readonly LinkCardFact[]
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="link-card"
      data-badge-size="compact"
      {...cutTextTitles}
      className={cn(
        "row-host @container/card flex min-w-0 flex-col overflow-clip surface text-sm",
        className
      )}
    >
      <RowLink href={href} label={label} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-4 py-3">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <CutText className="min-w-0 leading-6 font-medium">{title}</CutText>
          {badge ? <span className="flex shrink-0">{badge}</span> : null}
        </div>
        {tags || note ? (
          <div className="flex min-h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {tags}
            {note ? <CutText className="min-w-0">{note}</CutText> : null}
          </div>
        ) : null}
      </div>
      {facts.length || children ? (
        // At the bottom, so the hairlines of a row of cards line up.
        <div className="mt-auto grid grid-cols-[minmax(0,1fr)] gap-3 border-t px-4 py-3">
          {facts.length ? (
            // 2x2 wrap on narrow cards; equal single-row columns once wide enough.
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 @[20rem]/card:auto-cols-[minmax(max-content,1fr)] @[20rem]/card:grid-flow-col @[20rem]/card:grid-cols-none">
              {facts.map((fact) => (
                <div key={fact.label} className={DEFINITION}>
                  <dt className={cn(DEFINITION_LABEL, "whitespace-nowrap")}>
                    {fact.label}
                  </dt>
                  <dd
                    className={cn(
                      DEFINITION_VALUE,
                      "font-medium whitespace-nowrap tabular-nums"
                    )}
                  >
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {children}
        </div>
      ) : null}
    </div>
  )
}
