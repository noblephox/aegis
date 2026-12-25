import {
  countDividedCells,
  dividedStripGridClasses,
  Stat,
  type FigureTone,
} from "@/components/kit/stat"
import { Delta } from "@/components/widgets/delta"
import type { KpiDelta } from "@/components/widgets/kpi-card"
import { cn } from "@/lib/utils"

/**
 * Figures joined in one surface with hairlines between them, for three to six
 * that belong together: a detail page's `Facts` strip, whose cells can also
 * show a change and say what it is against. Set like `Facts`:
 * a kicker label, then the 14px figure with its note beside it. For figures
 * that lead a page use `KpiCard`s. Two per row below 480px, two (for 2 or 4
 * items) or three from 480px, and one row for up to 6 items or a 4-column grid
 * for 7+ from 768px up.
 */
export function KpiStrip({
  children,
  empty,
  className,
}: {
  children: React.ReactNode
  /** Shown when there are no items to render. */
  empty?: React.ReactNode
  className?: string
}) {
  const count = countDividedCells(children)
  if (count === 0) return empty ?? null
  return (
    <div
      data-slot="kpi-strip"
      className={cn("@container/strip min-w-0", className)}
    >
      <div className={dividedStripGridClasses(count, "strip")}>
        {/* In two columns an odd last cell takes the whole row: no empty cell. */}
        {children}
      </div>
    </div>
  )
}

export function KpiStripItem({
  label,
  value,
  tone,
  delta,
  from,
  period,
  className,
}: {
  label: string
  value: React.ReactNode
  /** Semantic color tone so colored strings keep primitive CutText + tabular-nums. */
  tone?: FigureTone
  delta?: KpiDelta
  /** The previous figure: "from 207,300". */
  from?: React.ReactNode
  /** A second fact: what the change is against, "2 muted". */
  period?: React.ReactNode
  className?: string
}) {
  return (
    <Stat
      data-slot="kpi-strip-item"
      label={label}
      value={value}
      tone={tone}
      change={
        delta ? <Delta {...delta} look="text" className="text-xs" /> : null
      }
      hint={
        from ? (
          <span className="tabular-nums">
            from {from}
            {period ? <> · {period}</> : null}
          </span>
        ) : (
          period
        )
      }
      className={className}
    />
  )
}
