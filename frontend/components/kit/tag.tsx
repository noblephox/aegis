import { Children } from "react"

import { CutText } from "@/components/kit/cut-text"
import type { BadgeSize } from "@/components/kit/status-badge"
import { isNumericValue } from "@/lib/format"
import { cn } from "@/lib/utils"

/** The tag shape (Tag, and any tenant/region badge a panel adds) (sized by `--tag-*`, docs/DESIGN_GUIDELINES.md §4). */
export const TAG_CLASS =
  "inline-flex h-(--tag-h) max-w-full min-w-0 shrink-0 items-center gap-1 rounded-full px-(--pill-px) text-(length:--tag-text) leading-(--pill-leading) font-medium whitespace-nowrap transition-[background-color,border-color] duration-150 [&_svg]:size-(--tag-icon) [&_svg]:shrink-0"

/**
 * The one small tag (docs/DESIGN_GUIDELINES.md §4). Compact in rows
 * (21px high, 12px text: the compact pill's height and text), regular off rows (`h-6`, 13px:
 * the regular pill's height; page headers, dialog titles, save bars,
 * definition lists): the place picks the size, `size` overrides it. Never a link,
 * never a status colour. It keeps its width beside other content, and truncates
 * only when its own parent is narrower than it.
 *
 * - `fill` (default): a descriptive word (a type, a plan, an environment,
 *   a kind). A rounded pill with a soft line (`border-pill-line bg-pill`), see-through, so it stands off
 *   a lit row as off a resting one. Never in a field: its values are text.
 * - `dashed`: "not the normal case" (off, expired, removed, not judged): plain
 *   grey text, no fill and no outline.
 */
export function Tag({
  children,
  variant = "fill",
  mono = false,
  title,
  size,
  className,
}: {
  children: React.ReactNode
  size?: BadgeSize
  variant?: "fill" | "dashed"
  mono?: boolean
  title?: string
  className?: string
}) {
  return (
    <span
      title={title}
      data-slot="tag"
      data-badge-size={size}
      translate={mono ? "no" : undefined}
      className={cn(
        TAG_CLASS,
        variant === "fill"
          ? "border border-pill-line bg-pill bg-clip-border text-foreground has-data-[icon=inline-end]:pe-[calc(var(--pill-px)-0.125rem)] has-data-[icon=inline-start]:ps-[calc(var(--pill-px)-0.125rem)] has-[>svg:first-child:not(:last-child)]:ps-[calc(var(--pill-px)-0.125rem)] has-[>svg:last-child:not(:first-child)]:pe-[calc(var(--pill-px)-0.125rem)]"
          : "border border-transparent px-0 text-muted-foreground",
        isNumericValue(children) && "tabular-nums",
        mono && "font-mono",
        className
      )}
    >
      {/* Text truncates when the tag is given less room than it needs;
          icons keep their size. */}
      {Children.map(children, (child) =>
        typeof child === "string" || typeof child === "number" ? (
          <CutText>{child}</CutText>
        ) : (
          child
        )
      )}
    </span>
  )
}
