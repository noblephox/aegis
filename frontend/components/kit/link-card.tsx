"use client"

import { isValidElement } from "react"

import {
  contentWidth,
  kickerWidth,
  measuringAt,
} from "@/components/kit/cell-width"
import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import {
  DEFINITION,
  DEFINITION_LABEL,
  DEFINITION_VALUE,
} from "@/components/kit/definition"
import { RowLink } from "@/components/kit/row-link"
import {
  FIGURE_TONE,
  toneWord,
  type FigureTone,
} from "@/components/kit/stat"
import { isNumericValue } from "@/lib/format"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/** Rows looked at for the width of a fact, as many as a table's columns take. */
const MEASURED = 200

/**
 * How wide each fact is at its widest over a list's cards, as the custom
 * properties the cards read. Worked out from the elements, like a table's
 * columns (cell-width.ts), so the first paint has them.
 */
export function factWidths(
  cards: readonly React.ReactNode[],
  now: string | null
): React.CSSProperties {
  const widest: number[] = []
  measuringAt(now, () => {
    for (const card of cards.slice(0, MEASURED)) {
      if (!isValidElement<{ facts?: readonly LinkCardFact[] }>(card)) continue
      card.props.facts?.forEach((fact, index) => {
        widest[index] = Math.max(
          widest[index] ?? 0,
          kickerWidth(fact.label),
          contentWidth(fact.value, { size: 14, medium: true }) ?? 0
        )
      })
    }
  })
  return Object.fromEntries(
    widest.map((width, index) => [`--fact-${index}`, `${Math.ceil(width)}px`])
  )
}

export type LinkCardFact = {
  /** One or two words: "Health", "Incidents". */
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
        {/* The badge in the corner has the room over it that it has beside it, as in a Card. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-(--strip-px) pt-[calc(var(--strip-px)-1px)] pb-(--strip-py)">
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
          <div className="mt-auto grid grid-cols-[minmax(0,1fr)] gap-3 border-t border-(--inner-line) px-(--strip-px) py-(--strip-py)">
            {facts.length ? (
              // 2-col wrap only on very narrow cards (<18rem); 3-4 facts sit on one
              // content-sized row (`justify-between`), and one that does not fit goes
              // to a second line instead of cutting them all; 5+ facts wrap cleanly.
              <dl
                className={cn(
                  "grid grid-cols-2 gap-x-3 gap-y-2",
                  facts.length >= 5
                    ? "@[24rem]/card:grid-cols-3"
                    : facts.length >= 3
                      ? "@[18rem]/card:flex @[18rem]/card:flex-wrap @[18rem]/card:items-start @[18rem]/card:justify-between"
                      : "@[18rem]/card:auto-cols-fr @[18rem]/card:grid-flow-col @[18rem]/card:grid-cols-none"
                )}
              >
                {facts.map((fact, index) => (
                  <div
                    key={fact.label}
                    className={DEFINITION}
                    // In a CardList the same fact is as wide in every card, so
                    // the facts stand in columns down the page.
                    style={{ minWidth: `var(--fact-${index}, 0px)` }}
                  >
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
                        fact.tone && FIGURE_TONE[fact.tone]
                      )}
                    >
                      {fact.value}
                      {fact.tone ? toneWord(fact.tone) : null}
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
