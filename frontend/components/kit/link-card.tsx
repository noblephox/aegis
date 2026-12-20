"use client"

import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import {
  DEFINITION,
  DEFINITION_LABEL,
  DEFINITION_VALUE,
} from "@/components/kit/definition"
import { RowLink } from "@/components/kit/row-link"
import type { FigureTone } from "@/components/kit/stat"
import { isNumericValue } from "@/lib/format"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

const FACT_TONE: Record<FigureTone, string> = {
  default: "",
  ok: "text-ok-label",
  warn: "text-warn-label",
  info: "text-info-label",
  danger: "text-danger-label",
  muted: "text-muted-foreground",
}

export type LinkCardFact = {
  /** One or two words: "Health", "Open incidents". */
  label: string
  value: React.ReactNode
  /** Semantic color tone so colored strings keep primitive CutText + tabular-nums. */
  tone?: FigureTone
}

/**
 * A thing that opens, as a card: what a table row is to a table, for a dozen
 * things that read better side by side (in a CardGrid). Drawn like the table
 * and the Facts strip: 14px text, table-size badges and tags, a hairline, and
 * up to four short labelled facts under it. Like table rows, clickable cards
 * share unified `--table-hover` hover fill; it draws the row's one focus ring,
 * and arrows move between cards.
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
  const safe = safeHref(href)
  return (
    <div
      data-slot="link-card"
      data-badge-size="compact"
      {...cutTextTitles}
      className={cn(
        "@container/card flex min-w-0 flex-col overflow-clip surface text-sm",
        className
      )}
    >
      <div className={cn("flex min-w-0 flex-1 flex-col", safe && "row-host")}>
        {safe ? <RowLink href={safe} label={label} /> : null}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-(--strip-px) py-(--strip-py)">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <CutText className="min-w-0 font-heading leading-5 font-medium">
            {title}
          </CutText>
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
        <div className="mt-auto grid grid-cols-[minmax(0,1fr)] gap-3 border-t px-(--strip-px) py-(--strip-py)">
          {facts.length ? (
            // 2-col wrap only on very narrow cards (<18rem); 3-4 facts sit on one
            // content-sized row (`justify-between`) so longer labels like "Open
            // incidents" never truncate inside a 3-col CardGrid; 5+ facts wrap cleanly.
            <dl
              className={cn(
                "grid grid-cols-2 gap-x-3 gap-y-2",
                facts.length >= 5
                  ? "@[24rem]/card:grid-cols-3"
                  : facts.length >= 3
                    ? "@[18rem]/card:flex @[18rem]/card:items-start @[18rem]/card:justify-between"
                    : "@[18rem]/card:auto-cols-fr @[18rem]/card:grid-flow-col @[18rem]/card:grid-cols-none"
              )}
            >
              {facts.map((fact) => (
                <div key={fact.label} className={DEFINITION}>
                  <CutText
                    as="dt"
                    text={fact.label}
                    className={cn(DEFINITION_LABEL, "min-w-0")}
                  >
                    {fact.label}
                  </CutText>
                  <CutText
                    as="dd"
                    text={
                      typeof fact.value === "string" ||
                      typeof fact.value === "number"
                        ? String(fact.value)
                        : undefined
                    }
                    className={cn(
                      DEFINITION_VALUE,
                      "font-medium",
                      isNumericValue(fact.value) && "tabular-nums",
                      fact.tone && FACT_TONE[fact.tone]
                    )}
                  >
                    {fact.value}
                  </CutText>
                </div>
              ))}
            </dl>
          ) : null}
          {children}
        </div>
      ) : null}
      </div>
    </div>
  )
}
