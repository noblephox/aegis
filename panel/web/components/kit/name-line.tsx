import { cn } from "@/lib/utils"

/**
 * A name and what trails it, on one line (a table cell's primary column, a
 * list row's title). The one way to write "name + id" or "name + tag":
 *
 *   <NameLine mono secondary={run.key}>{run.service}</NameLine>
 *   <NameLine trailing={<Tag>Default</Tag>}>{policy.name}</NameLine>
 *
 * When the line is too narrow for both, the `secondary` text goes first, and
 * it goes whole: an id cut to "run-0..." or to a sliver says nothing. Only
 * then does the name truncate. `trailing` chips keep their size.
 *
 * `wrap` lets the name wrap instead (a column with `wrap: "clamp-2"`).
 */
export function NameLine({
  children,
  secondary,
  leading,
  trailing,
  mono = false,
  wrap = false,
  className,
}: {
  /** The name. */
  children: React.ReactNode
  /** Quiet text after the name (an id, a unit): the first thing to truncate. */
  secondary?: React.ReactNode
  /** An icon before the name. */
  leading?: React.ReactNode
  /** Chips after the name (Tag, StatusBadge): never truncated. */
  trailing?: React.ReactNode
  /** Identifiers (slugs, service names) read in mono. */
  mono?: boolean
  /** Let the name wrap rather than truncate. */
  wrap?: boolean
  className?: string
}) {
  const name = (
    <span
      className={cn(
        "max-w-full min-w-0 font-medium",
        mono && "font-mono",
        !wrap && "truncate"
      )}
    >
      {children}
    </span>
  )
  const hasSecondary = secondary != null && secondary !== ""
  return (
    <div data-slot="name-line" className={cn("cell-line", className)}>
      {leading}
      {hasSecondary && !wrap ? (
        // One line high and wrapping: when the id no longer fits beside the
        // name it drops to a second line, which is clipped away. The outer
        // span is the cell line's child (table rules pad and trim those);
        // the inner one keeps its exact height whatever the outer is given.
        <span className="flex min-w-0">
          <span className="flex h-6 min-w-0 flex-wrap items-baseline gap-x-1.5 overflow-hidden">
            {name}
            <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">
              {secondary}
            </span>
          </span>
        </span>
      ) : (
        <>
          {name}
          {hasSecondary ? (
            <span className="min-w-0 font-mono text-xs text-muted-foreground">
              {secondary}
            </span>
          ) : null}
        </>
      )}
      {trailing}
    </div>
  )
}
