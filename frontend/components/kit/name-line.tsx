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
 * then does the name truncate. `trailing` chips keep their size; a long `Tag`
 * alone gives way too: it is cut before the name has less than about half the
 * line.
 *
 * `wrap` lets the name wrap instead (a column with `wrap: "clamp-2"`): it gets
 * the whole width, and the `secondary` stands after it only where there is room.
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
  /** Chips after the name: a StatusBadge is never cut, a Tag past half the line is. */
  trailing?: React.ReactNode
  /** Identifiers (slugs, service names) read in mono. */
  mono?: boolean
  /** Let the name wrap rather than truncate. */
  wrap?: boolean
  className?: string
}) {
  const name = (
    <span
      translate={mono ? "no" : undefined}
      className={cn(
        "max-w-full min-w-0 font-medium",
        mono && "font-mono",
        // Clip, not hidden: Firefox does not apply `text-box` to a box with
        // `overflow: hidden`, and the name would hang low in its row.
        !wrap && "truncate overflow-clip"
      )}
    >
      {children}
    </span>
  )
  const hasSecondary = secondary != null && secondary !== ""
  // The secondary has no height: where it does not fit beside the name it drops
  // under the line's edge and is clipped away, without making the row taller.
  const wraps = wrap && hasSecondary
  return (
    <div
      data-slot="name-line"
      data-secondary={wraps ? "" : undefined}
      className={cn(
        // A tag starts at half the line, or at its own width where that is less,
        // and takes what the name leaves: the name shrinks only down to the rest.
        "cell-line [&>[data-slot=tag]]:max-w-max [&>[data-slot=tag]]:flex-[1_0_50%]",
        wraps && "flex-wrap content-center items-baseline gap-y-0 overflow-clip",
        className
      )}
    >
      {leading}
      {hasSecondary && !wrap ? (
        // One line high and wrapping: when the id no longer fits beside the
        // name it drops to a second line, which is clipped away. Table CSS
        // (app/kit.css) targets the inner flex children for `text-box-trim`
        // directly and centres line 1 vertically inside `h-6`, while `gap-y-6`
        // pushes any wrapped secondary past the clip edge without clipping
        // ascenders/descenders.
        <span className="flex min-w-0">
          <span className="flex h-6 min-w-0 flex-wrap content-start items-baseline gap-x-1.5 gap-y-6 overflow-hidden">
            {name}
            <span
              translate="no"
              className="font-mono text-xs whitespace-nowrap text-muted-foreground"
            >
              {secondary}
            </span>
          </span>
        </span>
      ) : (
        <>
          {name}
          {hasSecondary ? (
            <span
              translate="no"
              data-slot="name-secondary"
              className="h-0 font-mono text-xs leading-6 whitespace-nowrap text-muted-foreground"
            >
              {secondary}
            </span>
          ) : null}
        </>
      )}
      {trailing}
    </div>
  )
}
