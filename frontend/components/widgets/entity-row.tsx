"use client"

import { Fragment } from "react"

import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import { NameLine } from "@/components/kit/name-line"
import { RowLink } from "@/components/kit/row-link"
import { isNumericValue } from "@/lib/format"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/**
 * One thing in two lines: its name with its badges, a 12px line of facts
 * under it, and what tells it apart (a bar, a figure, a time) at the right.
 * When `href` is a safe same-origin path, the whole row opens it. Put it in a
 * `CappedList`, or in the `<li>`s of a `divide-y surface` list.
 *
 * `facts` are joined by dots, the most important first: the end of the line
 * is what a narrow screen cuts.
 */
export function EntityRow({
  href,
  name,
  mono,
  badges,
  facts,
  children,
}: {
  /** The thing's page (same-origin path). Omit for a non-interactive row. */
  href?: string
  name: string
  /** The name is an identifier (a slug, a service). */
  mono?: boolean
  /** After the name: a StatusBadge, a Tag. */
  badges?: React.ReactNode
  facts?: readonly string[]
  /** At the row's end. */
  children?: React.ReactNode
}) {
  const safe = safeHref(href)
  const hasFacts = Boolean(facts && facts.length > 0)
  return (
    <div
      data-slot="entity-row"
      {...cutTextTitles}
      className={cn(
        "@container/row flex items-center justify-between gap-4 px-(--surface-pad) py-3 text-sm",
        safe && "row-host"
      )}
    >
      {safe ? <RowLink href={safe} label={`Open ${name}`} /> : null}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <NameLine
          mono={mono}
          className="text-sm @max-[28rem]/row:[&>[data-slot=badge]~[data-slot=tag]]:hidden"
          trailing={badges}
        >
          {name}
        </NameLine>
        {hasFacts && facts ? (
          <CutText
            as="p"
            text={facts.join(" · ")}
            className="text-xs text-muted-foreground"
          >
            {facts.map((fact, index) => (
              <Fragment key={`${index}-${fact}`}>
                {index > 0 ? " · " : null}
                {isNumericValue(fact) ? (
                  <span className="tabular-nums">{fact}</span>
                ) : (
                  fact
                )}
              </Fragment>
            ))}
          </CutText>
        ) : null}
      </div>
      {children ? (
        <div className="flex shrink-0 items-center gap-6 text-sm">{children}</div>
      ) : null}
    </div>
  )
}
