import type { LucideIcon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { RowLink } from "@/components/kit/row-link"
import { CARD_BLEED, CARD_INSET } from "@/components/widgets/ranked-list"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/**
 * A short list of things coming up or waiting, in hairline rows: an icon, a
 * title, a line under it, and a figure at the end. With `href` the whole row
 * opens that page. Three to six rows.
 */
export function ItemList({
  label,
  items,
  className,
}: {
  /** Names the list for assistive tech. */
  label: string
  items: readonly {
    key: string
    icon: LucideIcon
    title: string
    detail?: React.ReactNode
    /** At the row's end: an amount, a count. */
    value?: React.ReactNode
    /** Same-origin path; the whole row becomes the link. */
    href?: string
  }[]
  className?: string
}) {
  return (
    <ul
      aria-label={label}
      data-slot="item-list"
      className={cn("divide-y border-t", CARD_BLEED, className)}
    >
      {items.map((item) => {
        const href = safeHref(item.href)
        return (
          <li
            key={item.key}
            className={cn(
              "flex items-center gap-3 py-2.5",
              CARD_INSET,
              href && "row-host"
            )}
          >
            {href ? <RowLink href={href} label={`Open ${item.title}`} /> : null}
            <item.icon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <div className="min-w-0 flex-1">
              <CutText as="div" className="text-sm font-medium">
                {item.title}
              </CutText>
              {item.detail ? (
                <div className="truncate text-xs text-muted-foreground">
                  {item.detail}
                </div>
              ) : null}
            </div>
            {item.value ? (
              <div className="shrink-0 text-sm font-medium tabular-nums">{item.value}</div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
