import type { LucideIcon } from "lucide-react"

import { CutText, CutTextList } from "@/components/kit/cut-text"
import { RowLink } from "@/components/kit/row-link"
import { CARD_BLEED, CARD_INSET } from "@/components/ui/card"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/**
 * A short list of things coming up or waiting, in hairline rows: an icon, a
 * title, a line under it, and a figure at the end. With `href` the whole row
 * opens that page. Three to six rows; more in pages, with `columns={1}`: a wide
 * card shows two columns otherwise.
 */
export function ItemList({
  label,
  "aria-label": ariaLabel,
  items,
  empty,
  columns,
  className,
}: {
  /** Names the list for assistive tech. */
  label?: string
  "aria-label"?: string
  items: readonly {
    key: string
    icon: LucideIcon
    title: string
    /** Right after the title: its state (a `StatusBadge`). */
    badge?: React.ReactNode
    detail?: React.ReactNode
    /** At the row's end: an amount, a count. */
    value?: React.ReactNode
    /** Same-origin path; the whole row becomes the link. */
    href?: string
  }[]
  /** Shown when there are no items (returns `null` when omitted). */
  empty?: React.ReactNode
  /** One under another on a wide card too. */
  columns?: 1
  className?: string
}) {
  if (items.length === 0) return empty ? <>{empty}</> : null
  return (
    <CutTextList
      aria-label={ariaLabel ?? label}
      data-slot="item-list"
      data-columns={columns}
      className={cn(
        "divide-y border-t group-has-data-[slot=card-header]/card:in-data-[slot=card-content]:first:-mt-2",
        CARD_BLEED,
        className
      )}
    >
      {items.map((item) => {
        const href = safeHref(item.href)
        const detailText =
          typeof item.detail === "string" || typeof item.detail === "number"
            ? String(item.detail)
            : undefined
        return (
          <li
            key={item.key}
            className={cn(
              "flex items-center gap-3 py-2.5 last:rounded-b-xl group-has-data-[slot=card-footer]/card:last:rounded-b-none",
              CARD_INSET,
              href && "row-host"
            )}
          >
            {href ? <RowLink href={href} label={`Open ${item.title}`} /> : null}
            <item.icon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <div className="grid min-w-0 flex-1 gap-0.5">
              {item.badge ? (
                // As high as a title alone, so rows with a badge and without agree.
                <div className="flex min-w-0 items-center gap-1.5 *:last:-my-0.5 *:last:shrink-0">
                  <CutText as="div" className="text-sm font-medium">
                    {item.title}
                  </CutText>
                  {item.badge}
                </div>
              ) : (
                <CutText as="div" className="text-sm font-medium">
                  {item.title}
                </CutText>
              )}
              {item.detail ? (
                <CutText
                  as="div"
                  text={detailText}
                  className="text-xs text-muted-foreground"
                >
                  {item.detail}
                </CutText>
              ) : null}
            </div>
            {item.value !== undefined &&
            item.value !== null &&
            item.value !== "" &&
            item.value !== false ? (
              <div className="shrink-0 text-sm font-medium tabular-nums">
                {item.value}
              </div>
            ) : null}
          </li>
        )
      })}
    </CutTextList>
  )
}
