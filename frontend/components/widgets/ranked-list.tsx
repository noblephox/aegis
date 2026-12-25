import { CARD_BLEED, CARD_INSET } from "@/components/ui/card"
import { barScale } from "@/components/kit/bar-list"
import { CutText } from "@/components/kit/cut-text"
import { Delta } from "@/components/widgets/delta"
import type { KpiDelta } from "@/components/widgets/kpi-card"
import { cn } from "@/lib/utils"

export { CARD_BLEED, CARD_INSET } from "@/components/ui/card"

/**
 * The top few of something, in table rows: a name with its badge (or a line
 * under it), an optional grey bar for its share, then up to two figures under
 * small column names. Five to eight rows; a longer or sortable list is a
 * table (`DataTable`).
 */
export function RankedList({
  label,
  columns,
  rows,
  cap,
  empty,
  className,
}: {
  /** Names the list for assistive tech, and heads its first column. */
  label: string
  /** The figure columns' names, left to right (one or more). */
  columns: readonly string[]
  rows: readonly {
    key: string
    name: string
    /** After the name: a StatusBadge, a Tag. */
    badge?: React.ReactNode
    detail?: string
    /** 0..1 of the largest: a thin grey bar before the figures. */
    share?: number
    /** One per column. */
    values: readonly React.ReactNode[]
    delta?: KpiDelta
  }[]
  /** Maximum rows to show (slices `rows` to the first `cap` entries). */
  cap?: number
  /** Shown when `rows` is empty. */
  empty?: React.ReactNode
  className?: string
}) {
  const visibleRows =
    cap !== undefined && Number.isFinite(cap)
      ? rows.slice(0, Math.max(0, Math.floor(cap)))
      : rows
  if (visibleRows.length === 0) return empty ?? null
  const bars = visibleRows.some((row) => row.share !== undefined)
  // The bar only repeats the figure, so it gives way to the name: it takes what
  // the longest name leaves, and no name is cut before the bars are down to 64px.
  const gridTemplateColumns = [
    bars ? "minmax(0, max-content) minmax(4rem, 1fr)" : "minmax(0, 1fr)",
    ...columns.map(() => "auto"),
  ].join(" ")
  return (
    <div
      className={cn(
        "@container/ranked flex flex-auto flex-col in-data-[slot=card-content]:first:-mt-2",
        CARD_BLEED,
        className
      )}
    >
      <div
        role="table"
        aria-label={label}
        data-slot="ranked-list"
        // In a card stretched to its neighbour the rows share the height, up to 64px.
        className="grid grow grid-rows-[max-content]"
        style={{
          gridTemplateColumns,
          maxHeight: `${2.25 + visibleRows.length * 4}rem`,
        }}
      >
        <div
          role="row"
          className={cn(
            "col-span-full grid h-9 grid-cols-subgrid items-center gap-x-4 border-b text-xs font-medium text-muted-foreground",
            CARD_INSET
          )}
        >
          <CutText
            as="div"
            role="columnheader"
            className={cn(bars && "col-span-2")}
          >
            {label}
          </CutText>
          {columns.map((column) => (
            <div
              key={column}
              role="columnheader"
              className="text-end whitespace-nowrap"
            >
              {column}
            </div>
          ))}
        </div>
        {visibleRows.map((row) => (
          <div
            key={row.key}
            role="row"
            className={cn(
              "col-span-full grid min-h-11 grid-cols-subgrid items-center gap-x-4 border-b border-(--row-divider) py-2 text-sm transition-colors duration-150 ease-out last:border-b-0 hover:bg-table-hover",
              CARD_INSET
            )}
          >
            <div
              role="cell"
              className={cn(
                "grid min-w-0 gap-0.5",
                bars && "@max-[24rem]/ranked:col-span-2"
              )}
            >
              <div className="flex min-w-0 items-baseline gap-2 [&>[data-slot=badge]]:self-center [&>[data-slot=tag]]:self-center">
                <CutText className="font-medium">{row.name}</CutText>
                {row.badge}
                {row.delta ? (
                  <Delta {...row.delta} look="text" className="text-xs" />
                ) : null}
              </div>
              {row.detail ? (
                <CutText as="div" className="text-xs text-muted-foreground">
                  {row.detail}
                </CutText>
              ) : null}
            </div>
            {bars ? (
              <div
                aria-hidden
                className="h-1.5 w-full max-w-24 justify-self-end overflow-hidden rounded-full bg-track @max-[24rem]/ranked:hidden @[28rem]/ranked:max-w-36 @[40rem]/ranked:max-w-48"
              >
                <div
                  className="h-full rounded-full bg-chart-value transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none"
                  style={{ width: `${barScale(row.share ?? 0) * 100}%` }}
                />
              </div>
            ) : null}
            {row.values.map((value, index) => (
              <div
                key={index}
                role="cell"
                className={cn(
                  "text-end whitespace-nowrap tabular-nums",
                  // The last figure leads; one before it is a note to it.
                  index < row.values.length - 1
                    ? "text-xs text-muted-foreground"
                    : "font-medium"
                )}
              >
                {value}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
