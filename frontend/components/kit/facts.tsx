import { useId } from "react"

import {
  contentWidth,
  keptWidth,
  kickerWidth,
} from "@/components/kit/cell-width"
import { CutText } from "@/components/kit/cut-text"
import { DEFINITION, DEFINITION_LABEL } from "@/components/kit/definition"
import { FigureLine, type FigureTone } from "@/components/kit/stat"
import { cn } from "@/lib/utils"

export type Fact = {
  label: string
  value: React.ReactNode
  /** Render string values in JetBrains Mono (`text-xs`, `translate="no"`) on the same baseline as sibling cells. */
  mono?: boolean
  /** Semantic color tone so colored strings keep primitive CutText + tabular-nums. */
  tone?: FigureTone
  /** A few muted words beside the value (under it where there is no room). */
  hint?: React.ReactNode
  /** The last of up to six facts: chips (what it belongs to). It takes two shares of the
   *  one-row strip, and a line of its own where the strip folds. */
  wide?: boolean
}

/** Past this a value is a sentence, not a figure to show whole. */
const MAX_VALUE_PX = 240
/** A cell's side padding (`--strip-px` twice), and a hairline and a hair to spare. */
const CELL_PX = 32 + 3

/** What a fact's cell has to show whole: its label, its chip or id, its figure. */
function factWidth({ label, value, mono = false }: Fact): number {
  const figure =
    typeof value === "string" || typeof value === "number"
      ? contentWidth(value, { size: mono ? 13 : 14, medium: true, mono })
      : keptWidth(value, { size: 14, medium: true })
  return (
    Math.max(kickerWidth(label), Math.min(figure ?? 0, MAX_VALUE_PX)) + CELL_PX
  )
}

/**
 * The strip's shapes start at fixed widths; the rules here hold the one
 * before where a cell of the next would cut what it holds. Worked out from
 * the elements, like a table's columns (cell-width.ts), so the first paint is
 * final. Empty for most strips.
 */
function holdCss(
  id: string,
  items: readonly Fact[],
  { cells, midCols, wide }: { cells: number; midCols: number; wide: boolean }
): string {
  const n = items.length
  const widths = items.map(factWidth)
  const widest = Math.max(...widths.slice(0, cells))
  const row = wide ? Math.max(widest, widths[n - 1] / 2) * (n + 1) : widest * n
  // [from, columns, the width at which nothing in them is cut]
  const shapes: [number, number, number][] = [[0, 2, 0]]
  if (n <= 6) {
    if (midCols === 3) shapes.push([480, 3, widest * 3])
    shapes.push([768, n, row])
  } else {
    shapes.push([576, 4, widest * 4])
    if (n <= 8) shapes.push([960, n, row])
  }
  const list = `[data-facts="${id}"]`
  const rules: string[] = []
  for (let at = shapes.length - 1; at > 0; at--) {
    const [from, , needs] = shapes[at]
    if (needs <= from) continue
    const cols = shapes[at - 1][1]
    const span = cols - ((cells - 1) % cols)
    rules.push(
      `@container facts (min-width:${from}px) and (max-width:${Math.ceil(needs) - 0.02}px){` +
        `${list}{grid-auto-flow:row!important;grid-template-columns:repeat(${cols},minmax(0,1fr))!important;gap:1px!important}` +
        `${list}>*{box-shadow:none!important;padding-inline:var(--strip-px)!important}` +
        `${list}>:nth-child(${cells}){grid-column:span ${span}!important}` +
        (wide ? `${list}>:last-child{grid-column:1/-1!important}` : "") +
        "}"
    )
  }
  return rules.join("")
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
 * Each of these waits until the widest label, chip or figure fits its cell
 * whole (`holdCss`); until then the strip stays in the shape before it.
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
  const id = useId()
  const n = items.length
  const wide = n <= 6 && Boolean(items[n - 1]?.wide)
  if (n === 0) return empty ?? null
  const singleRow = n <= 6
  const denseSingleRow = n === 7 || n === 8
  // A wide fact has its own line where the strip folds: the others fill theirs.
  const cells = wide ? n - 1 : n
  // Never an empty slot (it would show the hairline colour as a slab): two and
  // four facts stay 2-up at medium container widths, and the last cell spans
  // whatever its row has left, resetting cleanly at wide container widths.
  const midCols = cells === 2 || cells === 4 ? 2 : 3
  const lastSpan = singleRow
    ? cn(
        cells % 2 === 1 && "col-span-2",
        midCols === 3 && cells % 3 === 0 && "@[480px]/facts:col-span-1",
        midCols === 3 && cells % 3 === 1 && "@[480px]/facts:col-span-3",
        midCols === 3 && cells % 3 === 2 && "@[480px]/facts:col-span-2",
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
  const hold = holdCss(id, items, { cells, midCols, wide })
  return (
    <div
      data-slot="facts"
      className={cn("@container/facts min-w-0", className)}
    >
      {hold ? <style>{hold}</style> : null}
      <dl
        data-slot="facts-list"
        data-badge-size="regular"
        data-wide={wide || undefined}
        data-facts={id}
        className={cn(
          "surface-divided grid-cols-2 *:px-(--strip-px)",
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
                  "@[60rem]/facts:grid-cols-7 @[60rem]/facts:*:px-3 @[60rem]/facts:*:first:pl-4 @[60rem]/facts:*:last:pr-4",
                n === 8 &&
                  "@[60rem]/facts:grid-cols-8 @[60rem]/facts:*:px-3 @[60rem]/facts:*:first:pl-4 @[60rem]/facts:*:last:pr-4"
              )
        )}
      >
        {items.map((fact, index) => (
          <div
            key={fact.label}
            className={cn(
              DEFINITION,
              "self-stretch",
              index === cells - 1 && lastSpan,
              wide &&
                index === n - 1 &&
                "col-span-full @[48rem]/facts:col-span-2"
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
              mono={fact.mono}
              tone={fact.tone}
              note={fact.hint}
            />
          </div>
        ))}
      </dl>
    </div>
  )
}
