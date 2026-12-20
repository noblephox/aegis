import { ArrowDownRightIcon, ArrowUpRightIcon, MinusIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * A change against the previous period: an arrow and the figure, green when
 * the change is good and red when it is bad. `value` is a signed number;
 * `text` is what to print (so the caller formats it: "+12.5%", "-$410").
 * A drop is bad unless `goodWhen="down"` (latency, error rate, cost).
 *
 * `look="badge"` is a filled pill; `look="text"` is coloured text for a line
 * such as "+15.8% vs last week".
 */
export function Delta({
  value,
  text,
  goodWhen = "up",
  look = "badge",
  size,
  className,
}: {
  value: number
  text: string
  goodWhen?: "up" | "down"
  look?: "badge" | "text"
  /** Override contextual badge sizing (`compact` in rows, `regular` in headers/strips). */
  size?: "compact" | "regular"
  className?: string
}) {
  const flat = !Number.isFinite(value) || value === 0
  const good = flat ? null : value > 0 === (goodWhen === "up")
  const Icon = flat
    ? MinusIcon
    : value > 0
      ? ArrowUpRightIcon
      : ArrowDownRightIcon
  const direction = flat ? "No change" : value > 0 ? "Up" : "Down"
  if (look === "text")
    return (
      <span
        data-slot="delta"
        data-good={good === null ? undefined : good}
        className={cn(
          "shrink-0 font-medium whitespace-nowrap tabular-nums",
          good === null
            ? "text-muted-foreground"
            : good
              ? "text-ok-label"
              : "text-danger-label",
          className
        )}
      >
        <span className="sr-only">{direction}: </span>
        {text}
      </span>
    )
  return (
    <span
      data-slot="delta"
      data-badge-size={size}
      data-good={good === null ? undefined : good}
      className={cn(
        "inline-flex h-(--pill-h) shrink-0 items-center gap-1 rounded-full border px-(--pill-px) pl-[calc(var(--pill-px)-0.125rem)] text-(length:--pill-text) leading-(--pill-leading) font-medium whitespace-nowrap tabular-nums transition-[background-color,border-color] duration-150 [&>svg]:size-(--pill-icon)",
        good === null
          ? "border-border bg-pill bg-clip-border text-label-fg"
          : good
            ? "border-ok-edge bg-ok-bg bg-clip-border text-ok-fg"
            : "border-danger-edge bg-danger-bg bg-clip-border text-danger-fg",
        className
      )}
    >
      <Icon className="shrink-0" aria-hidden />
      <span className="sr-only">{direction}: </span>
      {text}
    </span>
  )
}
