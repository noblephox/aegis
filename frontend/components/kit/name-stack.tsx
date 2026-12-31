import { CutText } from "@/components/kit/cut-text"
import { cn } from "@/lib/utils"

/**
 * A name with a quiet line under it (a person and what they do, a project and
 * its address), in a table cell, a list row or a card. Both lines are cut at the
 * end with the whole text in a tooltip; without a `note` the name stands alone.
 *
 *   <NameStack mono note={user.note}>{user.username}</NameStack>
 *
 * A short id that fits on the name's own line is a `NameLine`.
 */
export function NameStack({
  children,
  note,
  mono = false,
  trailing,
  className,
}: {
  /** The name. */
  children: React.ReactNode
  /** The quiet line. Left out when missing. */
  note?: React.ReactNode
  /** The name is an identifier (a slug, a user name). */
  mono?: boolean
  /** After the name: a StatusBadge, a Tag. */
  trailing?: React.ReactNode
  className?: string
}) {
  const name = (
    <CutText
      translate={mono ? "no" : undefined}
      className={cn("text-sm font-medium", mono && "font-mono")}
    >
      {children}
    </CutText>
  )
  return (
    <div data-slot="name-stack" className={cn("grid min-w-0 gap-0.5", className)}>
      {trailing ? (
        <div className="flex min-w-0 items-center gap-1.5">
          {name}
          {trailing}
        </div>
      ) : (
        name
      )}
      {note ? (
        <CutText className="text-xs text-muted-foreground">{note}</CutText>
      ) : null}
    </div>
  )
}
