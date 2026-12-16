import { BigNumber, FIGURE } from "@/components/kit/stat"
import { Delta } from "@/components/widgets/delta"
import { Sparkline } from "@/components/widgets/sparkline"
import { Card, CardContent } from "@/components/ui/card"
import { cn } from "@/lib/utils"

export type KpiDelta = {
  /** Signed change; its sign picks the arrow. */
  value: number
  /** What to print: "+12.5%". */
  text: string
  /** A drop is good (latency, errors, cost). */
  goodWhen?: "up" | "down"
}

/**
 * One headline figure as a quiet, read-only card: the label, the figure with
 * its trend as a grey line beside it, and one 12px line with the change and a
 * second fact. A card with a trend is no taller than one without.
 * Use two to four in a `KpiCardGrid` at the top of a dashboard.
 */
export function KpiCard({
  label,
  value,
  delta,
  caption,
  trend,
  className,
}: {
  label: string
  /** The figure. A plain number is a count: compact from 1M ("143M"),
   *  exact on hover and for screen readers. */
  value: React.ReactNode
  /** The change, coloured text before the caption. */
  delta?: KpiDelta
  /** A second fact under the figure ("4 failed · 8 degraded"), or what the
   *  change is against ("from 1,831 a day ago"). Nothing to add: leave it out. */
  caption?: React.ReactNode
  /** The figure over time, oldest first: draws a sparkline beside it. */
  trend?: readonly number[]
  className?: string
}) {
  return (
    <Card data-slot="kpi-card" className={cn("@container/kpi", className)}>
      <CardContent className="grid gap-2">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="flex min-h-6 flex-col items-stretch justify-between gap-x-3 gap-y-2 @[12.5rem]/kpi:flex-row @[12.5rem]/kpi:items-center">
          <div className={cn(FIGURE, "min-w-0 truncate leading-none")}>
            {typeof value === "number" ? <BigNumber value={value} /> : value}
          </div>
          {trend ? (
            <Sparkline
              data={trend}
              height={24}
              className="h-6 w-full max-w-none min-w-14 @[12.5rem]/kpi:max-w-28 @[12.5rem]/kpi:flex-1"
            />
          ) : null}
        </div>
        {delta || caption ? (
          <p className="text-xs text-muted-foreground">
            {delta ? <Delta {...delta} look="text" /> : null}
            {delta && caption ? " " : null}
            {caption}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

/** KPI cards side by side: two per row (a phone), then four as its own width allows.
 *  One block, like any CardGrid: 8px apart. */
export function KpiCardGrid({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div data-slot="kpi-card-grid" className={cn("@container/kpis", className)}>
      <div className="grid grid-cols-2 gap-2 @min-[56rem]/kpis:grid-cols-4">
        {children}
      </div>
    </div>
  )
}
