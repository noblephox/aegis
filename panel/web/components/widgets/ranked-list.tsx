import { barScale } from "@/components/kit/bar-list"
import { CutText } from "@/components/kit/cut-text"
import { Delta } from "@/components/widgets/delta"
import type { KpiDelta } from "@/components/widgets/kpi-card"
import { cn } from "@/lib/utils"

/**
 * A list inside a card reaches the card's edges, like a table: its hairlines
 * run the full width and its rows are padded as the card is. At the card's
 * end it takes the card's bottom padding too. Outside a card it changes
 * nothing.
 */
export const CARD_BLEED =
  "-mx-[var(--card-spacing,0px)] last:-mb-[var(--card-spacing,0px)]"
/** Its rows' own inset. */
export const CARD_INSET = "px-[var(--card-spacing,0px)]"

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
  className,
}: {
  /** Names the list for assistive tech, and heads its first column. */
  label: string
  /** The figure columns' names, left to right (one or two). */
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
  className?: string
}) {
  const bars = rows.some((row) => row.share !== undefined)
  return (
    <div className={cn("@container/ranked", CARD_BLEED, className)}>
      <div
        role="table"
        aria-label={label}
        data-slot="ranked-list"
        className={cn(
          "grid",
          bars
            ? columns.length > 1
              ? "grid-cols-[minmax(0,1fr)_auto_auto_auto]"
              : "grid-cols-[minmax(0,1fr)_auto_auto]"
            : columns.length > 1
              ? "grid-cols-[minmax(0,1fr)_auto_auto]"
              : "grid-cols-[minmax(0,1fr)_auto]"
        )}
      >
        <div
          role="row"
          className={cn(
            "col-span-full grid h-9 grid-cols-subgrid items-center gap-x-4 border-b text-xs font-medium text-muted-foreground",
            CARD_INSET
          )}
        >
          <div role="columnheader" className={cn(bars && "col-span-2")}>
            {label}
          </div>
          {columns.map((column) => (
            <div key={column} role="columnheader" className="text-end">
              {column}
            </div>
          ))}
        </div>
        {rows.map((row) => (
          <div
            key={row.key}
            role="row"
            className={cn(
              "col-span-full grid min-h-11 grid-cols-subgrid items-center gap-x-4 border-b py-2 text-sm last:border-b-0",
              CARD_INSET
            )}
          >
            <div
              role="cell"
              className={cn("min-w-0", bars && "@max-md/ranked:col-span-2")}
            >
              <div className="flex min-w-0 items-center gap-2">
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
                className="h-1.5 w-24 overflow-hidden rounded-full bg-track @max-md/ranked:hidden"
              >
                <div
                  className="h-full rounded-full bg-chart-value transition-[width,background-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                  style={{ width: `${barScale(row.share ?? 0) * 100}%` }}
                />
              </div>
            ) : null}
            {row.values.map((value, index) => (
              <div
                key={index}
                role="cell"
                className={cn(
                  "text-end tabular-nums",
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
