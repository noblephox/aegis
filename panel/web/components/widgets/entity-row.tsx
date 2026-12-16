import { Fragment } from "react"

import { CutText } from "@/components/kit/cut-text"
import { NameLine } from "@/components/kit/name-line"
import { RowLink } from "@/components/kit/row-link"

/** Non-hyphenated tokens containing digits (avoids widening hyphens in slugs like "tier-3"). */
const isNumericFact = (fact: string) => /\d/.test(fact) && !fact.includes("-")

/**
 * One thing in two lines: its name with its badges, a 12px line of facts
 * under it, and what tells it apart (a bar, a figure, a time) at the right.
 * The whole row opens it. Put it in a `CappedList`, or in the `<li>`s of a
 * `divide-y surface` list.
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
  /** The thing's page. */
  href: string
  name: string
  /** The name is an identifier (a slug, a service). */
  mono?: boolean
  /** After the name: a StatusBadge, a Tag. */
  badges?: React.ReactNode
  facts: readonly string[]
  /** At the row's end. */
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="entity-row"
      className="row-host flex items-center justify-between gap-4 px-4 py-3"
    >
      <RowLink href={href} label={`Open ${name}`} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <NameLine
          mono={mono}
          className="text-sm max-sm:[&>[data-slot=badge]~[data-slot=tag]]:hidden"
          trailing={badges}
        >
          {name}
        </NameLine>
        <CutText
          as="p"
          text={facts.join(" · ")}
          className="text-xs text-muted-foreground"
        >
          {facts.map((fact, index) => (
            <Fragment key={`${index}-${fact}`}>
              {index > 0 ? " · " : null}
              {isNumericFact(fact) ? (
                <span className="tabular-nums">{fact}</span>
              ) : (
                fact
              )}
            </Fragment>
          ))}
        </CutText>
      </div>
      {children ? (
        <div className="flex shrink-0 items-center gap-6">{children}</div>
      ) : null}
    </div>
  )
}
