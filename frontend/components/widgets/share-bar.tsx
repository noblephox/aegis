import { chartColor, KEY_MARK } from "@/components/widgets/chart-card"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Active parts shown before the rest fold into "Other (n)": four and Other. */
export const SHARE_BAR_MAX_PARTS = 5

type ShareBarPart = {
  key: string
  label: string
  share: number
  color?: string
}

type ShareBarRow = ShareBarPart & { fill: string }

/**
 * The parts as drawn: at or below `SHARE_BAR_MAX_PARTS` active parts, every
 * input part stays in order (zeros stay as `width: 0%` so bar transitions stay
 * smooth); past `SHARE_BAR_MAX_PARTS`, the four largest active shares stay (in
 * their own order) and the rest fold into `"Other (n)"`.
 */
export function shareBarRows(parts: readonly ShareBarPart[]): ShareBarRow[] {
  const active: { part: ShareBarPart; index: number }[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (Number.isFinite(part.share) && part.share > 0) {
      active.push({ part, index: i })
    }
  }
  if (active.length <= SHARE_BAR_MAX_PARTS) {
    return parts.map((part, index) => ({
      ...part,
      share: Number.isFinite(part.share) && part.share > 0 ? part.share : 0,
      fill: part.color ?? chartColor(index),
    }))
  }
  const kept = new Set(
    [...active]
      .sort((a, b) => b.part.share - a.part.share)
      .slice(0, SHARE_BAR_MAX_PARTS - 1)
      .map((entry) => entry.index)
  )
  const keptParts = active
    .filter((entry) => kept.has(entry.index))
    .map((entry) => entry.part)
  const rest = active
    .filter((entry) => !kept.has(entry.index))
    .map((entry) => entry.part)
  return [
    ...keptParts.map((part, index) => ({
      ...part,
      fill: part.color ?? chartColor(index),
    })),
    {
      key: "__other",
      label: `Other (${num(rest.length)})`,
      share: rest.reduce((sum, part) => sum + part.share, 0),
      fill: chartColor(SHARE_BAR_MAX_PARTS - 1),
    },
  ]
}

/**
 * One line cut into shares: how a total splits, at a glance, with the names
 * under it. Lighter than a donut; use it above a ranked list, or with
 * `names={false}` at the end of a row that says the figures itself. As thick
 * as a `Meter`. A part worth 0 is left out: "0 warning" is no news. Past five
 * active parts the four largest stay and the rest fold into "Other (n)".
 * `summary` is read in place of the picture.
 */
export function ShareBar({
  parts,
  summary,
  names = true,
  className,
}: {
  parts: readonly ShareBarPart[]
  summary: string
  /** List the parts under the bar. */
  names?: boolean
  className?: string
}) {
  const rows = shareBarRows(parts)
  const total = rows.reduce((sum, part) => sum + part.share, 0) || 1
  const firstActiveIndex = rows.findIndex((part) => part.share > 0)
  return (
    <div data-slot="share-bar" className={cn("flex flex-col gap-2", className)}>
      <div
        role="img"
        aria-label={summary}
        className={cn(
          "flex h-1.5 overflow-hidden rounded-full",
          // Nothing to split: the empty track.
          firstActiveIndex === -1 && "bg-track"
        )}
      >
        {rows.map((part, index) => {
          const active = part.share > 0
          return (
            <div
              key={part.key}
              aria-hidden
              data-empty={active ? undefined : ""}
              className={cn(
                "rounded-full transition-[width,opacity,margin-left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                active ? "min-w-1 opacity-100" : "min-w-0 opacity-0",
                active && index > firstActiveIndex && "ml-0.5"
              )}
              style={{
                backgroundColor: part.fill,
                width: active ? `${(part.share / total) * 100}%` : "0%",
              }}
            />
          )
        })}
      </div>
      {names && firstActiveIndex !== -1 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {rows.map((part) =>
            part.share > 0 ? (
              <li key={part.key} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={KEY_MARK}
                  style={{ backgroundColor: part.fill }}
                />
                <span className="text-xs text-muted-foreground">
                  {part.label}
                </span>
              </li>
            ) : null
          )}
        </ul>
      ) : null}
    </div>
  )
}
