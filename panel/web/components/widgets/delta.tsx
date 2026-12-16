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
  className,
}: {
  value: number
  text: string
  goodWhen?: "up" | "down"
  look?: "badge" | "text"
  className?: string
}) {
  const flat = value === 0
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
          "font-medium tabular-nums",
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
      data-good={good === null ? undefined : good}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full px-1.5 text-xs font-medium whitespace-nowrap tabular-nums",
        good === null
          ? "bg-label text-muted-foreground"
          : good
            ? "bg-ok-bg text-ok-fg"
            : "bg-danger-bg text-danger-fg",
        className
      )}
    >
      <Icon className="size-3" aria-hidden />
      <span className="sr-only">{direction}: </span>
      {text}
    </span>
  )
}
