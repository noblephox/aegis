import { useId } from "react"

import { CutText } from "@/components/kit/cut-text"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Usage against a ceiling: in-flight vs concurrency limit, pool size vs
 * target, a stability score. The bar is the point; a number alone does not
 * say how close to saturated it is. The bar is grey, like a BarList's, and
 * coloured only from `warnAt`: never the theme's own colour, which in a red
 * or orange theme would read as an alarm.
 */
export function Meter({
  label,
  value,
  max,
  /** Fraction of `max` from which the bar turns warn. Left out, it never does. */
  warnAt,
  /** Fraction of `max` from which the bar turns danger (takes precedence over `warnAt`). */
  dangerAt,
  format,
  note,
  variant = "default",
  hideLabel = false,
  className,
}: {
  label: React.ReactNode
  value: number
  max: number
  warnAt?: number
  dangerAt?: number
  format?: (n: number) => string
  note?: React.ReactNode
  /**
   * - `"default"`: label + value/max header above the bar (cards, detail pages).
   * - `"inline"`: compact single-line `label · bar · value` for table cells
   *   (stack pairs with `<MeterStack>`).
   */
  variant?: "default" | "inline"
  /** Hide the visible label on inline meters while keeping `aria-labelledby` intact. */
  hideLabel?: boolean
  className?: string
}) {
  const id = useId()
  const fmt = format ?? ((n: number) => num(n))
  const safeMax = max > 0 ? max : 1
  const fraction = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
  const critical = dangerAt !== undefined && max > 0 && value / max >= dangerAt
  const hot =
    !critical && warnAt !== undefined && max > 0 && value / max >= warnAt
  const barTone = critical
    ? "bg-chart-danger"
    : hot
      ? "bg-chart-warn"
      : "bg-chart-value"
  const valueTone = critical
    ? "text-danger-label"
    : hot
      ? "text-warn-label"
      : undefined
  // Out of 100 it is a percentage: "47%" says what "47/100" does.
  const ofHundred = max === 100 && !format
  const valueNow = max > 0 ? Math.min(Math.max(value, 0), max) : 0
  // The colour of a bar past its limit, in a word for who does not see it.
  const state = critical ? ", critical" : hot ? ", high" : ""
  const valueText = `${fmt(value)} of ${fmt(max)}${state}`
  const pct = max > 0 && value > 0 ? Math.max(fraction * 100, 4) : 0

  if (variant === "inline") {
    const inlineValue = format
      ? format(value)
      : max === 100
        ? `${num(Math.round((value / max) * 100))}%`
        : `${num(value)}/${num(max)}`
    return (
      <div
        data-slot="meter"
        data-variant="inline"
        data-hide-label={hideLabel || undefined}
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5 text-xs",
          hideLabel &&
            "min-w-28 max-w-48 group-data-[slot=meter-stack]/meter-stack:min-w-0 group-data-[slot=meter-stack]/meter-stack:max-w-none in-[[data-slot=table-cell]]:min-w-0 in-[[data-slot=table-cell]]:max-w-none",
          className
        )}
      >
        {hideLabel ? (
          <span id={id} className="sr-only">
            {label}
          </span>
        ) : (
          <CutText
            id={id}
            className="min-w-8 max-w-28 shrink-0 text-xs leading-4 text-muted-foreground"
          >
            {label}
          </CutText>
        )}
        <div
          role="meter"
          aria-valuemin={0}
          aria-valuemax={safeMax}
          aria-valuenow={valueNow}
          aria-labelledby={id}
          aria-valuetext={valueText}
          className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-track group-data-[slot=meter-stack]/meter-stack:min-w-4 group-has-[>[data-slot=meter]:not([data-hide-label])]/meter-stack:col-start-2 in-[[data-slot=table-cell]]:min-w-4"
        >
          <div
            className={cn(
              "h-full rounded-full transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none",
              barTone
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span
          className={cn(
            "min-w-8 shrink-0 text-right text-xs leading-4 font-medium tabular-nums transition-colors duration-300 ease-out group-has-[>[data-slot=meter]:not([data-hide-label])]/meter-stack:col-start-3",
            valueTone ?? "text-foreground"
          )}
        >
          {inlineValue}
        </span>
      </div>
    )
  }

  return (
    <div data-slot="meter" className={cn("grid content-start gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <CutText id={id} className="font-medium">
          {label}
        </CutText>
        <span className="shrink-0 tabular-nums">
          <span
            className={cn(
              "font-medium transition-colors duration-300 ease-out",
              valueTone
            )}
          >
            {ofHundred ? `${num(Math.round(value))}%` : fmt(value)}
          </span>
          {ofHundred ? null : (
            <span className="text-muted-foreground">/{fmt(max)}</span>
          )}
        </span>
      </div>
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={valueNow}
        aria-labelledby={id}
        aria-valuetext={valueText}
        className="h-1.5 w-full overflow-hidden rounded-full bg-track"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none",
            barTone
          )}
          // A floor keeps a non-zero value visible.
          style={{ width: `${pct}%` }}
        />
      </div>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  )
}

/**
 * Tight vertical stack (`gap-1`) for paired `<Meter variant="inline" />` bars
 * (e.g. CPU + Memory) inside table cells without inflating row height. The
 * bars share their columns, so they start and end together.
 */
export function MeterStack({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-slot="meter-stack"
      className={cn(
        "group/meter-stack grid min-w-0 grid-cols-[minmax(1rem,1fr)_auto] gap-1 has-[>[data-slot=meter]:not([data-hide-label])]:grid-cols-[auto_minmax(1rem,1fr)_auto] *:col-span-full *:grid *:grid-cols-subgrid",
        className
      )}
    >
      {children}
    </div>
  )
}
