"use client"

import { ChevronRightIcon } from "lucide-react"

import { DISCLOSURE_ROW } from "@/components/kit/disclosure"
import { OverflowList } from "@/components/kit/overflow-list"
import { ErrorBlock } from "@/components/kit/states"
import { Tag } from "@/components/kit/tag"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { DASH, num } from "@/lib/format"
import { cn } from "@/lib/utils"

type Values = Record<string, unknown>

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0)

/** One value as plain text (the inline form and titles). */
export function valueText(value: unknown): string {
  if (isEmpty(value)) return DASH
  // Words, not a language's literals: "Yes"/"No", never "True"/"False".
  if (typeof value === "boolean") return value ? "Yes" : "No"
  // Numbers through the one formatter: "2,000", not "2000".
  if (typeof value === "number") return num(value)
  if (Array.isArray(value)) return value.map(String).join(", ")
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

/** The keys in display order: `order` first (those present), then the rest A–Z. */
export function orderedKeys(values: Values, order: readonly string[] = []) {
  return [
    ...order.filter((key) => Object.hasOwn(values, key)),
    ...Object.keys(values)
      .filter((key) => !order.includes(key))
      .sort(),
  ]
}

function Value({
  label,
  value,
  mono,
}: {
  label: string
  value: unknown
  /** An identifier, code or hash: monospace. Words and numbers stay plain. */
  mono: boolean
}) {
  if (isEmpty(value))
    return <span className="text-muted-foreground">{DASH}</span>
  if (Array.isArray(value)) {
    // The shared Tag, two lines then "+N more".
    const texts = value.map((item) => String(item))
    return (
      <OverflowList
        noun={label.toLowerCase()}
        texts={texts}
        itemHeight={20}
        className="w-full py-0.5"
      >
        {texts.map((text, i) => (
          <Tag key={`${i}-${text}`} mono={mono}>
            {text}
          </Tag>
        ))}
      </OverflowList>
    )
  }
  if (typeof value === "object")
    return (
      <code translate="no" className="font-mono text-xs break-all">
        {valueText(value)}
      </code>
    )
  return (
    <span
      translate={mono ? "no" : undefined}
      className={cn(
        "min-w-0 [overflow-wrap:anywhere] tabular-nums",
        mono && "font-mono text-xs"
      )}
    >
      {valueText(value)}
    </span>
  )
}

/**
 * Arguments, options or any flat key → value record as a definition grid:
 * the keys in `order` first, then the rest A–Z; lists as tags (two lines,
 * then "+N more"); booleans as Yes/No; numbers through `num`; nested objects as JSON.
 * Values are plain text (names, Yes/No and numbers are words); only the keys
 * in `mono` (identifiers, codes, hashes) and nested JSON are monospace. A "Raw
 * JSON" disclosure when `raw` is given. `compare` marks the keys whose value
 * differs from it (before → after diffs in a history).
 *
 *   <KeyValueGrid values={job.args} order={["mode", "limit"]}
 *     labels={{ dry_run: "Dry run" }} mono={["job_id"]} raw={job.args_raw} />
 */
export function KeyValueGrid({
  values,
  order,
  labels = {},
  mono = [],
  raw,
  compare,
  inline = false,
  empty = "No values.",
  className,
}: {
  values: Values | null | undefined
  /** Keys shown first, in this order. */
  order?: readonly string[]
  /** Display names; a key without one shows as is. */
  labels?: Record<string, string>
  /** Keys whose values are identifiers, codes or hashes: set in mono. */
  mono?: readonly string[]
  raw?: Values | null
  compare?: Values | null
  /** One line, "mode full · limit 500 · ...", for headers and table cells. */
  inline?: boolean
  empty?: string
  className?: string
}) {
  const keys = values ? orderedKeys(values, order) : []
  if (!values || keys.length === 0)
    return inline ? (
      <span className={cn("text-xs text-muted-foreground", className)}>
        {empty}
      </span>
    ) : (
      <p className={cn("text-sm text-muted-foreground", className)}>{empty}</p>
    )
  // hasOwn: a backend key like `constructor` must not find Object's method.
  const labelOf = (key: string) =>
    Object.hasOwn(labels, key) ? labels[key] : key
  const changed = (key: string) =>
    compare != null &&
    JSON.stringify(compare[key] ?? null) !== JSON.stringify(values[key] ?? null)

  if (inline) {
    return (
      <span className={cn("text-xs text-muted-foreground", className)}>
        {keys
          .map(
            (key) => `${labelOf(key).toLowerCase()} ${valueText(values[key])}`
          )
          .join(" · ")}
      </span>
    )
  }

  return (
    <div className={cn("grid min-w-0 gap-3", className)}>
      <dl className="grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        {keys.map((key) => (
          <div key={key} className="contents">
            <dt
              className={cn(
                "text-xs leading-5 text-muted-foreground",
                changed(key) && "font-medium text-foreground"
              )}
            >
              {labelOf(key)}
            </dt>
            {/* One value style: plain text on the label's 20px line,
                whether text or tags; mono only for `mono` keys and JSON. */}
            <dd
              className={cn(
                "flex min-h-5 min-w-0 items-start text-sm leading-5",
                changed(key) && "rounded-sm bg-info-bg px-1"
              )}
            >
              <Value
                label={labelOf(key)}
                value={values[key]}
                mono={mono.includes(key)}
              />
            </dd>
          </div>
        ))}
      </dl>
      {raw ? (
        <Collapsible>
          <CollapsibleTrigger className={DISCLOSURE_ROW}>
            <ChevronRightIcon
              className="size-4 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[panel-open]:rotate-90"
              aria-hidden
            />
            Raw JSON
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <ErrorBlock label="raw values">
              {JSON.stringify(raw, null, 2)}
            </ErrorBlock>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}
