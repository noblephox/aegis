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
 * container (`@container/facts`):
 * - up to 6 items: 2 columns below 480px, 2 (for 2 or 4 items) or 3 from 480px,
 *   and a single equal row from 768px (`@[48rem]/facts`);
 * - 7 or 8 items: 2 columns on phones (`4x2`), 4 columns (`2x4`) from 576px
 *   (`@[36rem]/facts`), and a compact single row (`1x7` / `1x8`) from 960px
 *   (`@[60rem]/facts`), folding cleanly back to `2x4` as the viewport shrinks;
 * - 9+ items: 2 columns below 576px and a 4-column grid from 576px up.
 *
 *   <Facts items={[{ label: "Fired", value: <Time iso={run.fired_at} /> }, ...]} />
 */
export function Facts({
  items,
  empty,
  className,
}: {
  items: Fact[]
  /** Shown when `items` is empty. */
  empty?: React.ReactNode
  className?: string
}) {
  const n = items.length
  if (n === 0) return empty ?? null
  const singleRow = n <= 6
  const denseSingleRow = n === 7 || n === 8
  // Never an empty slot (it would show the hairline colour as a slab): two and
  // four facts stay 2-up at medium container widths, and the last cell spans
  // whatever its row has left, resetting cleanly at wide container widths.
  const midCols = n === 2 || n === 4 ? 2 : 3
  const lastSpan = singleRow
    ? cn(
        n % 2 === 1 && "col-span-2",
        midCols === 3 && n % 3 === 0 && "@[480px]/facts:col-span-1",
        midCols === 3 && n % 3 === 1 && "@[480px]/facts:col-span-3",
        midCols === 3 && n % 3 === 2 && "@[480px]/facts:col-span-2",
        "@[48rem]/facts:col-span-1"
      )
    : cn(
        n % 2 === 1 && "col-span-2",
        n % 4 === 0 && "@[36rem]/facts:col-span-1",
        n % 4 === 1 && "@[36rem]/facts:col-span-4",
        n % 4 === 2 && "@[36rem]/facts:col-span-3",
        n % 4 === 3 && "@[36rem]/facts:col-span-2",
        denseSingleRow && "@[60rem]/facts:col-span-1"
      )
  return (
    <div data-slot="facts" className={cn("@container/facts min-w-0", className)}>
      <dl
        data-slot="facts-list"
        data-badge-size="regular"
        className={cn(
          "surface-divided grid-cols-2 *:px-(--strip-px) *:py-(--strip-py)",
          singleRow
            ? cn(
                midCols === 2
                  ? "@[480px]/facts:grid-cols-2"
                  : "@[480px]/facts:grid-cols-3",
                "@[48rem]/facts:auto-cols-fr @[48rem]/facts:grid-flow-col @[48rem]/facts:grid-cols-none"
              )
            : cn(
                "@[36rem]/facts:grid-cols-4",
                n === 7 &&
                  "@[60rem]/facts:grid-cols-7 @[60rem]/facts:*:px-3 @[60rem]/facts:*:py-2.5 @[60rem]/facts:*:first:pl-4 @[60rem]/facts:*:last:pr-4",
                n === 8 &&
                  "@[60rem]/facts:grid-cols-8 @[60rem]/facts:*:px-3 @[60rem]/facts:*:py-2.5 @[60rem]/facts:*:first:pl-4 @[60rem]/facts:*:last:pr-4"
              )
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
              className={cn(DEFINITION_LABEL, "h-4 min-w-0")}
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
