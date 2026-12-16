import { Fragment } from "react"

import { DASH } from "@/lib/format"
import { cn } from "@/lib/utils"

/*
 * Label → value pairs (docs/DESIGN_GUIDELINES.md §7 Data display): ONE shape for every
 * field and definition list (Facts, Meta, detail panels, sheets).
 *   label: `text-xs leading-4 text-muted-foreground`, one 16px line
 *   gap:   4px (`gap-1`)
 *   value: `text-sm`, a 24px line (`min-h-6 leading-6`): text, a chip or a
 *          badge all fill the same 24px box, so the space under a value is
 *          the same whatever it holds ("Used by" chips vs an "Errors" rate).
 * Badges inside a value take the regular size (`data-badge-size`).
 */
// Cells stretch to their row (a self-start cell left a two-tone
// strip under the shorter of two side-by-side cells); content stays on top.
export const DEFINITION = "grid min-w-0 content-start gap-1"
export const DEFINITION_LABEL = "text-xs leading-4 text-muted-foreground"
// Component boxes (badges, chips: `data-slot`) straight in the value sit on
// the 24px line's top (a 24px badge fills it exactly; baseline alignment
// dropped it 1px). Plain text spans keep the baseline.
export const DEFINITION_VALUE =
  "min-h-6 min-w-0 text-sm leading-6 break-words [&>[data-slot]]:align-top"

/**
 * A `<dl>` grid of Definitions: equal columns, `gap-x-6 gap-y-4`.
 *
 *   <DefinitionList columns={4}>
 *     <Definition label="Scope">Run</Definition>
 *     <Definition label="Used by" span>{chips}</Definition>
 *   </DefinitionList>
 */
export function DefinitionList({
  columns = 4,
  className,
  children,
}: {
  /** Maximum columns in wide containers (automatically collapses in narrow cards/asides). */
  columns?: 1 | 2 | 3 | 4
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className="@container min-w-0">
      <dl
        data-badge-size="regular"
        className={cn(
          "grid grid-cols-1 gap-x-6 gap-y-4",
          columns >= 2 && "@[22rem]:grid-cols-2",
          columns >= 3 && "@[34rem]:grid-cols-3",
          columns >= 4 && "@[46rem]:grid-cols-4",
          className
        )}
      >
        {children}
      </dl>
    </div>
  )
}

/**
 * A plain-text value wraps after `@ . _ -` first, never mid-word;
 * `break-words` is only the last resort for one unbroken run. Short atomic
 * tokens (IDs, slugs, versions <= 20 chars with no whitespace) stay intact.
 * An email keeps its domain whole: "billing@" / "example.com".
 */
function withBreaks(text: string) {
  if (text.length <= 20 && !/\s/.test(text)) return text
  const at = text.lastIndexOf("@")
  const local = at > 0 ? text.slice(0, at + 1) : text
  const parts = [
    ...local.split(/(?<=[@._-])(?=.)/),
    ...(at > 0 && at < text.length - 1 ? [text.slice(at + 1)] : []),
  ]
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ))
}

/** One label → value pair. Use inside a `<dl>` (DefinitionList, Facts). */
export function Definition({
  label,
  hint,
  span = false,
  className,
  valueClassName,
  children,
}: {
  label: React.ReactNode
  /** What the label means (a definition, on hover of the label). */
  hint?: string
  /** Take the whole row (chip lists). */
  span?: boolean
  className?: string
  valueClassName?: string
  children?: React.ReactNode
}) {
  const empty =
    children === null ||
    children === undefined ||
    children === "" ||
    children === DASH
  return (
    <div
      data-badge-size="regular"
      className={cn(DEFINITION, span && "col-span-full", className)}
    >
      <dt
        className={cn(DEFINITION_LABEL, hint && "w-fit cursor-help")}
        title={hint}
      >
        {label}
      </dt>
      <dd className={cn(DEFINITION_VALUE, valueClassName)}>
        {empty ? (
          <span className="text-muted-foreground">{DASH}</span>
        ) : typeof children === "string" ? (
          withBreaks(children)
        ) : (
          children
        )}
      </dd>
    </div>
  )
}
