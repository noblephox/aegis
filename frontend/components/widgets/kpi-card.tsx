import { CutText } from "@/components/kit/cut-text"
import {
  BigNumber,
  countDividedCells,
  FIGURE,
  FIGURE_BASE,
  FIGURE_TONE,
  type FigureTone,
} from "@/components/kit/stat"
import { Delta } from "@/components/widgets/delta"
import { Sparkline } from "@/components/widgets/sparkline"
import { Card, CardContent } from "@/components/ui/card"
import { isNumericValue } from "@/lib/format"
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
  tone = "default",
  delta,
  caption,
  trend,
  className,
}: {
  label: string
  /** The figure. A plain number is a count: compact from 1M ("143M"),
   *  exact on hover and for screen readers. */
  value: React.ReactNode
  /** Semantic tone for the headline figure (`"default"` neutral, or status tone). */
  tone?: FigureTone
  /** The change, coloured text before the caption. */
  delta?: KpiDelta
  /** A second fact under the figure ("4 failed · 8 degraded"), or what the
   *  change is against ("from 1,831 a day ago"). Nothing to add: leave it out. */
  caption?: React.ReactNode
  /** The figure over time, oldest first: draws a sparkline beside it. */
  trend?: readonly number[]
  className?: string
}) {
  const toneClass = FIGURE_TONE[tone]
  return (
    <Card
      data-widget="kpi-card"
      className={cn("@container/kpi min-w-0 py-3 sm:py-(--card-spacing)", className)}
    >
      <CardContent className="grid min-w-0 grid-cols-1 gap-2 px-3 sm:px-(--card-spacing)">
        <CutText
          as="div"
          text={label}
          className="h-4 min-w-0 text-xs leading-4 text-muted-foreground"
        >
          {label}
        </CutText>
        <div className="flex min-h-6 min-w-0 items-center justify-between gap-x-2 @[12.5rem]/kpi:gap-x-3">
          {typeof value === "number" ? (
            <div
              className={cn(
                FIGURE,
                toneClass,
                "-my-1 min-w-0 truncate py-1 leading-none"
              )}
            >
              <BigNumber value={value} />
            </div>
          ) : typeof value === "string" ? (
            <CutText
              as="div"
              text={value}
              className={cn(
                FIGURE_BASE,
                isNumericValue(value) && "tabular-nums",
                toneClass,
                "-my-1 py-1 leading-none"
              )}
            >
              {value}
            </CutText>
          ) : (
            <div
              className={cn(
                FIGURE_BASE,
                toneClass,
                "-my-1 min-w-0 py-1 leading-none not-has-[a,button,[data-slot=overflow-wrap],[data-slot=entity-chip]]:truncate"
              )}
            >
              {value}
            </div>
          )}
          {trend && trend.length >= 2 ? (
            <Sparkline
              data={trend}
              height={24}
              className="w-auto min-w-0 max-w-28 flex-1"
            />
          ) : null}
        </div>
        {delta || caption ? (
          <p className="text-xs text-muted-foreground tabular-nums">
            {delta ? <Delta {...delta} look="text" /> : null}
            {delta && caption ? " " : null}
            {caption}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

/** KPI cards side by side: adapts desktop columns to card count (1, 2, 3, or 4)
 *  with two per row on narrow viewports. One block, like any CardGrid: 12px apart. */
export function KpiCardGrid({
  children,
  empty,
  className,
}: {
  children: React.ReactNode
  /** Shown when there are no cards to render. */
  empty?: React.ReactNode
  className?: string
}) {
  const count = countDividedCells(children)
  if (count === 0) return empty ?? null
  return (
    <div data-slot="kpi-card-grid" className={cn("@container/kpis", className)}>
      <div
        className={cn(
          "grid gap-(--card-gap)",
          count === 1
            ? "grid-cols-1"
            : count === 2
              ? "grid-cols-2"
              : count === 3
                ? "grid-cols-2 @min-[56rem]/kpis:grid-cols-3"
                : "grid-cols-2 @min-[56rem]/kpis:grid-cols-4"
        )}
      >
        {children}
      </div>
    </div>
  )
}
