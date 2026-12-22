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
  const hasTrend = Boolean(trend && trend.length >= 2)
  const hasSub = Boolean(delta || caption)
  const figureClass = cn(
    "text-[1.75rem] leading-none font-semibold tracking-[-0.03em]",
    toneClass
  )
  const figureNode =
    typeof value === "number" ? (
      <div className={cn(FIGURE, figureClass, "min-w-0 truncate")}>
        <BigNumber value={value} />
      </div>
    ) : typeof value === "string" ? (
      <CutText
        as="div"
        text={value}
        className={cn(
          FIGURE_BASE,
          isNumericValue(value) && "tabular-nums",
          figureClass
        )}
      >
        {value}
      </CutText>
    ) : (
      <div
        className={cn(
          FIGURE_BASE,
          figureClass,
          "min-w-0 not-has-[a,button,[data-slot=overflow-wrap],[data-slot=entity-chip]]:truncate"
        )}
      >
        {value}
      </div>
    )

  return (
    <Card
      data-widget="kpi-card"
      className={cn("@container/kpi min-w-0", className)}
    >
      {hasTrend ? (
        <CardContent className="grid min-w-0 grid-cols-1 gap-2">
          <CutText
            as="div"
            text={label}
            className="min-w-0 text-[0.6875rem] leading-4 font-medium tracking-[0.055em] text-muted-foreground uppercase"
          >
            {label}
          </CutText>
          <div className="flex min-h-7 min-w-0 items-center justify-between gap-x-2 @[12.5rem]/kpi:gap-x-3">
            {figureNode}
            <Sparkline
              data={trend!}
              height={24}
              className="w-auto max-w-28 min-w-0 flex-1"
            />
          </div>
          {hasSub ? (
            <p className="text-xs leading-[1.125rem] text-pretty text-muted-foreground tabular-nums">
              {delta ? <Delta {...delta} look="text" /> : null}
              {delta && caption ? " " : null}
              {caption}
            </p>
          ) : null}
        </CardContent>
      ) : (
        <CardContent className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-[0.1875rem]">
          <div
            className={cn(
              "col-start-1 row-start-1 flex items-center self-stretch border-r border-(--v8-divider,var(--border)) pr-3.5",
              hasSub && "row-span-2"
            )}
          >
            {figureNode}
          </div>
          <CutText
            as="div"
            text={label}
            className={cn(
              "col-start-2 row-start-1 min-w-0 text-[0.6875rem] leading-4 font-medium tracking-[0.055em] text-muted-foreground uppercase",
              hasSub ? "self-end" : "self-center"
            )}
          >
            {label}
          </CutText>
          {hasSub ? (
            <p className="col-start-2 row-start-2 min-w-0 self-start text-xs leading-[1.125rem] text-pretty text-muted-foreground tabular-nums">
              {delta ? <Delta {...delta} look="text" /> : null}
              {delta && caption ? " " : null}
              {caption}
            </p>
          ) : null}
        </CardContent>
      )}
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
