import { Stat, type FigureTone } from "@/components/kit/stat"
import { Delta } from "@/components/widgets/delta"
import type { KpiDelta } from "@/components/widgets/kpi-card"
import { cn } from "@/lib/utils"

/**
 * Figures joined in one surface with hairlines between them, for three to six
 * that belong together: a detail page's `Facts` strip, whose cells can also
 * show a change and say what it is against. Set like `Facts`:
 * a 12px label, then the 14px figure with its note beside it. For figures
 * that lead a page use `KpiCard`s. Two per row when narrow (a phone), one row when there is room.
 */
export function KpiStrip({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="kpi-strip"
      className={cn("@container/strip min-w-0", className)}
    >
      <div className="surface-divided grid-cols-2 @[48rem]/strip:auto-cols-fr @[48rem]/strip:grid-flow-col @[48rem]/strip:grid-cols-none [&>*:last-child:nth-child(odd)]:col-span-2 @[48rem]/strip:[&>*:last-child:nth-child(odd)]:col-span-1">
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
  /** The previous figure: "from 207.3k". */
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
          <>
            from {from}
            {period ? <> · {period}</> : null}
          </>
        ) : (
          period
        )
      }
      className={cn("px-4 py-3", className)}
    />
  )
}
