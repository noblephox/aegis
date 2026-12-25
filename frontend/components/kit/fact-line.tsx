import { isValidElement } from "react"

import { StatusBadge } from "@/components/kit/status-badge"
import { Tag } from "@/components/kit/tag"
import { isNumericValue } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * One muted line of short facts joined by dots, the most important first (a
 * phone row, an `EntityRow`). A fact that does not fit is left out whole, with
 * its dot, from the end; only the first is ever cut. The dots part the facts, so
 * a `Tag` among them (a region) is its text, without the pill. A figure has
 * equal-width digits; in words they would tear a hyphen ("Mei-Ling").
 */
export function FactLine({
  facts,
  factSlot,
  className,
  ...props
}: {
  facts: readonly React.ReactNode[]
  /** `data-slot` of each fact. */
  factSlot?: string
} & Omit<React.ComponentProps<"div">, "children">) {
  return (
    <div
      data-slot="fact-line"
      className={cn("whole-facts min-w-0", className)}
      {...props}
    >
      {facts.map((fact, at) => (
        <div
          key={at}
          data-slot={factSlot}
          className={cn(
            "overflow-x-clip text-xs text-ellipsis whitespace-nowrap [&>div]:inline-flex [&>div]:min-h-0 [&>div]:items-center [&>div]:align-baseline [&>*]:leading-[inherit]",
            isNumericValue(nodeText(fact)) && "tabular-nums"
          )}
        >
          {at > 0 ? <span className="whitespace-pre normal-nums"> · </span> : null}
          {plainTag(fact)}
        </div>
      ))}
    </div>
  )
}

function plainTag(fact: React.ReactNode) {
  if (!isValidElement(fact) || fact.type !== Tag) return fact
  const { children, mono } = fact.props as React.ComponentProps<typeof Tag>
  return mono ? (
    <span translate="no" className="font-mono">
      {children}
    </span>
  ) : (
    children
  )
}

/** A cell's own words: its text, a NameLine's name, a StatusBadge's label. */
export function nodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean")
    return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join("")
  if (!isValidElement(node)) return ""
  const props = node.props as {
    children?: React.ReactNode
    className?: string
    look?: { label?: string }
  }
  if (node.type === StatusBadge)
    return props.children ? nodeText(props.children) : (props.look?.label ?? "")
  if (
    typeof node.type === "string" &&
    /\bsr-only\b/.test(props.className ?? "")
  )
    return ""
  return nodeText(props.children)
}
