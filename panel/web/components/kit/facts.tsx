import { CutText } from "@/components/kit/cut-text"
import { DEFINITION, DEFINITION_LABEL } from "@/components/kit/definition"
import { FigureLine, type FigureTone } from "@/components/kit/stat"
import { cn } from "@/lib/utils"

export type Fact = {
  label: string
  value: React.ReactNode
  /** Semantic color tone so colored strings keep primitive CutText + tabular-nums. */
  tone?: FigureTone
  /** A few muted words beside the value (under it where there is no room). */
  hint?: React.ReactNode
}

/**
 * The facts strip of a detail page (fired · started · ended · runtime ·
 * items): hairline-divided cells, `surface-divided`. Adapts to its own
 * container (`@container/facts`): 2 columns below 480px, 2 or 3 from 480px,
 * and from 768px a single row for up to 6 items or a 4-column grid for 7+
 * — so a half-width card or 8-fact strip never crushes cells.
 *
 *   <Facts items={[{ label: "Fired", value: <Time iso={run.fired_at} /> }, ...]} />
 */
export function Facts({
  items,
  className,
}: {
  items: Fact[]
  className?: string
}) {
  const n = items.length
  const singleRow = n <= 6
  // Never an empty slot (it would show the hairline colour as a slab): four
  // facts go 2 × 2 at medium container widths, and the last cell spans
  // whatever its row has left, resetting cleanly at wide container widths.
  const midCols = n === 4 ? 2 : 3
  const lastSpan = cn(
    n % 2 === 1 && "col-span-2",
    midCols === 3 && n % 3 === 0 && "@[480px]/facts:col-span-1",
    midCols === 3 && n % 3 === 1 && "@[480px]/facts:col-span-3",
    midCols === 3 && n % 3 === 2 && "@[480px]/facts:col-span-2",
    singleRow
      ? "@[48rem]/facts:col-span-1"
      : n % 4 === 0
        ? "@[48rem]/facts:col-span-1"
        : n % 4 === 1
          ? "@[48rem]/facts:col-span-4"
          : n % 4 === 2
            ? "@[48rem]/facts:col-span-3"
            : "@[48rem]/facts:col-span-2"
  )
  return (
    <div data-slot="facts" className={cn("@container/facts min-w-0", className)}>
      <dl
        data-slot="facts-list"
        data-badge-size="regular"
        className={cn(
          "surface-divided grid-cols-2",
          midCols === 2
            ? "@[480px]/facts:grid-cols-2"
            : "@[480px]/facts:grid-cols-3",
          singleRow
            ? "@[48rem]/facts:auto-cols-fr @[48rem]/facts:grid-flow-col @[48rem]/facts:grid-cols-none"
            : "@[48rem]/facts:grid-cols-4",
          "*:px-4 *:py-3"
        )}
      >
        {items.map((fact, index) => (
          <div
            key={fact.label}
            className={cn(
              DEFINITION,
              "self-stretch",
              index === n - 1 && lastSpan
            )}
          >
            {/* One line, matching Stat, so sibling values always align on the same y. */}
            <CutText
              as="dt"
              text={fact.label}
              className={cn(DEFINITION_LABEL, "h-4 min-w-0 leading-4")}
            >
              {fact.label}
            </CutText>
            <FigureLine
              as="dd"
              value={fact.value}
              tone={fact.tone}
              note={fact.hint}
            />
          </div>
        ))}
      </dl>
    </div>
  )
}
