import { Fragment } from "react"

import { DASH, isNumericValue } from "@/lib/format"
import { cn } from "@/lib/utils"

/*
 * Label → value pairs (docs/DESIGN_GUIDELINES.md §2 Layout, Surfaces & Spacing):
 * ONE shape for every field and definition list (Facts, Metadata, detail cards,
 * dialogs).
 *   label: `kicker` (11px capitals), one 16px line
 *   gap:   5px (`gap-1.25`); 7px over a chip, tag, badge or avatar, whose
 *          outline would stand closer to the label than text does (app/kit.css)
 *   value: `text-sm`, a 20px line (`min-h-5 leading-5`). A 24px part (tag,
 *          chip, badge, inline meter, avatar, copy button) is centred on it
 *          (`CENTRED_PARTS`), so the values of a row line up whatever they
 *          hold.
 * Badges inside a value take the regular size (`data-badge-size`).
 */
// Cells stretch to their row (a self-start cell left a two-tone
// strip under the shorter of two side-by-side cells); content stays on top.
export const DEFINITION = "grid min-w-0 content-start gap-1.25"
export const DEFINITION_LABEL = "kicker"
// Component boxes (badges, chips: `data-slot`) straight in the value sit on
// the line's top (baseline alignment dropped them 1px). Plain text spans keep
// the baseline.
export const DEFINITION_VALUE =
  "min-h-5 min-w-0 text-sm leading-5 break-words [&>[data-slot]]:align-top [&>[data-slot=meter][data-variant=inline]]:min-h-6 [&>[data-slot=meter][data-variant=inline]]:items-center"
// 24px parts reach 2px over the 20px line on both sides, so they share the
// middle of the text beside them. Layout containment keeps that reach out of
// the scroll height of the card around it; nothing is clipped.
const CENTRED_PARTS = cn(
  "has-[>:is([data-slot=meter][data-variant=inline],[data-slot=tag],[data-slot=badge],[data-slot=entity-chip],[data-slot=overflow-wrap])]:contain-layout [&>:is([data-slot=meter][data-variant=inline],[data-slot=tag],[data-slot=badge],[data-slot=entity-chip],[data-slot=overflow-wrap])]:-my-0.5",
  // An avatar or a copy button shares a wrapper with its text; the wrapper is the 24px part.
  "has-[>*>:is([data-slot=avatar],[data-size=icon-xs])]:contain-layout [&>:has(>:is([data-slot=avatar],[data-size=icon-xs]))]:-my-0.5 [&>:has(>:is([data-slot=avatar],[data-size=icon-xs]))]:align-top"
)

// A code value stands on the baseline of the values beside it. Its font sits 1px
// higher in a 20px line, so plain text is a span inside the 14px line that adds no
// height of its own; text with a copy button is centred on it and moves down.
const MONO_PARTS =
  "font-mono text-xs leading-5 [&>:has(>[data-size=icon-xs])>:first-child]:relative [&>:has(>[data-size=icon-xs])>:first-child]:top-px"

/**
 * A `<dl>` grid of Definitions: equal columns that stand under those of a
 * strip of figures (`Facts`) split the same way.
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
    <div className={cn("@container min-w-0", className)}>
      <dl
        data-slot="definition-list"
        data-columns={columns}
        data-badge-size="regular"
        className={cn(
          // Between two columns: what a strip has there, a cell's end, its line
          // and the next cell's start. Three or four columns that only just fit
          // keep 24px, so a chip is not cut for it.
          "grid grid-cols-1 gap-x-[calc(2*var(--surface-pad)+1px)] gap-y-4",
          // A rail beside the main column stays one column down to 22rem, as tall
          // as what it stands beside; stacked under it, short values pair up
          // (a linked chip needs the line for its name).
          columns >= 2 &&
            "@max-[56rem]/page:@[18rem]:not-has-data-[slot=entity-chip]:grid-cols-2 @[22rem]:grid-cols-2",
          // Those two columns keep the strip's gap at every width.
          columns >= 3 &&
            "@max-[56rem]/page:@[18rem]:not-has-data-[slot=entity-chip]:gap-x-[calc(2*var(--surface-pad)+1px)]",
          columns >= 3 && "@[28rem]:grid-cols-3 @[28rem]:@max-[34rem]:gap-x-6",
          columns >= 4 && "@[42rem]:grid-cols-4 @[42rem]:@max-[45rem]:gap-x-6"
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
 * tokens (IDs, slugs, versions <= 16 chars with no whitespace) stay intact: that
 * many fit one of a phone's two columns.
 * An email keeps its domain whole: "billing@" / "example.com".
 */
export function withBreaks(text: string) {
  if (text.length <= 16 && !/\s/.test(text)) return text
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
  mono = false,
  className,
  valueClassName,
  children,
}: {
  label: React.ReactNode
  /** What the label means (a definition, on hover of the label). */
  hint?: string
  /** Take the whole row (chip lists). */
  span?: boolean
  /** Identifier, code or hash value: monospace and never translated. */
  mono?: boolean
  className?: string
  valueClassName?: string
  children?: React.ReactNode
}) {
  const empty =
    children === null ||
    children === undefined ||
    children === "" ||
    children === DASH
  const text = typeof children === "string" || typeof children === "number"
  return (
    <div
      data-slot="definition"
      data-badge-size="regular"
      className={cn(DEFINITION, span && "col-span-full", className)}
    >
      <dt
        className={cn(DEFINITION_LABEL, hint && "w-fit cursor-help")}
        title={hint}
      >
        {label}
      </dt>
      <dd
        translate={mono ? "no" : undefined}
        className={cn(
          DEFINITION_VALUE,
          CENTRED_PARTS,
          !empty && isNumericValue(children) && "tabular-nums",
          mono && !empty && !text && MONO_PARTS,
          valueClassName
        )}
      >
        {empty ? (
          <span className="text-muted-foreground">{DASH}</span>
        ) : text ? (
          mono ? (
            <span className="font-mono text-xs" style={{ lineHeight: 0 }}>
              {withBreaks(String(children))}
            </span>
          ) : (
            withBreaks(String(children))
          )
        ) : (
          children
        )}
      </dd>
    </div>
  )
}
