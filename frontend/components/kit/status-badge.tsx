import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { cn } from "@/lib/utils"

/**
 * Five tones cover every status vocabulary in the panels so far. A project
 * maps its own states onto them once (see `defineStatuses`), so "failed" in
 * one panel and "firing" in another wear the same colour.
 */
export type Tone = "ok" | "warn" | "danger" | "info" | "neutral"

/**
 * Each tone is its generated status colour (docs/COLOR.md "Statuses"): status
 * tones wear a soft wash with a matching hairline edge
 * (`border-{status}-edge bg-clip-border`) and readable text, the same in every
 * theme (`ok` is green: Normal, Active, Enabled, Healthy); `neutral` wears the
 * bordered neutral pill (`border-border bg-pill`, resting white in Light and
 * surface-relative in Dark). Charts agree: `CHART_TONE.ok` is the ok line.
 */
export const TONE_CLASS: Record<Tone, string> = {
  ok: "border-ok-edge bg-ok-bg bg-clip-border text-ok-fg",
  warn: "border-warn-edge bg-warn-bg bg-clip-border text-warn-fg",
  danger: "border-danger-edge bg-danger-bg bg-clip-border text-danger-fg",
  info: "border-info-edge bg-info-bg bg-clip-border text-info-fg",
  neutral: "border-border bg-pill bg-clip-border text-label-fg",
}

export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-muted-foreground",
}

const TONE_ICON: Record<Tone, LucideIcon> = {
  ok: CircleCheckIcon,
  warn: TriangleAlertIcon,
  danger: OctagonXIcon,
  info: InfoIcon,
  neutral: CircleDashedIcon,
}

export type StatusLook = {
  tone: Tone
  label: string
  /** Override the tone’s default icon. */
  icon?: LucideIcon
  /** In-progress states spin. Colour alone never carries meaning. */
  busy?: boolean
}

/**
 * Declare a project’s status vocabulary once:
 *
 *   const RUN = defineStatuses({
 *     complete: { tone: "ok", label: "complete" },
 *     running:  { tone: "info", label: "running", busy: true },
 *     zombie:   { tone: "danger", label: "zombie" },
 *   })
 *   <StatusBadge look={RUN.zombie} />
 */
export function defineStatuses<K extends string>(
  map: Record<K, StatusLook>
): Record<K, StatusLook> {
  return map
}

export const UNKNOWN_STATUS: StatusLook = {
  tone: "neutral",
  label: "unknown",
  icon: CircleHelpIcon,
}

/**
 * Look up whatever string the backend sent. Anything not in the map is
 * UNKNOWN_STATUS, so a new backend state never breaks a row.
 */
export function statusOf<K extends string>(
  map: Record<K, StatusLook>,
  value: string | null | undefined
): StatusLook {
  return value && Object.hasOwn(map, value) ? map[value as K] : UNKNOWN_STATUS
}

/**
 * Badge size (docs/DESIGN_GUIDELINES.md §4 Badges). Omit it: the badge takes its place's
 * size (`data-badge-size` on an ancestor; compact in rows, regular in page
 * headers, definition lists, card and section headers). Pass it only to
 * override that.
 */
export type BadgeSize = "compact" | "regular"

/** The state's icon on its own, in its colour: what the badge shows, without the pill. */
const TONE_INK: Record<Tone, string> = {
  ok: "text-ok-icon",
  warn: "text-warn-icon",
  danger: "text-danger-icon",
  info: "text-info-icon",
  neutral: "text-muted-foreground",
}

/**
 * A state in running text or an option list: the badge's own icon in its
 * colour, then the plain word. A list of states never draws dots of its own:
 * build its options with `statusOptions`.
 *
 * The word is never coloured, in a strip (KpiStripItem, Facts) included: an
 * orange dark enough to read looks burnt, and the icon says it.
 */
export function StatusText({ look }: { look: StatusLook }) {
  const Icon = look.busy ? Loader2Icon : (look.icon ?? TONE_ICON[look.tone])
  return (
    // On the word's baseline, not the icon's edge, so a note beside lines up.
    <span
      data-slot="status-text"
      className="flex min-w-0 items-baseline gap-1.5"
    >
      <Icon
        data-slot={look.busy ? "spinner" : undefined}
        className={cn(
          "size-3.5 shrink-0 self-center",
          look.busy && "animate-spin",
          TONE_INK[look.tone]
        )}
        aria-hidden
      />
      <CutText>{look.label}</CutText>
    </span>
  )
}

/**
 * The options of a status or level filter (`MultiSelect`, `SelectField`),
 * from the same map the badges read:
 *
 *   <MultiSelect options={statusOptions(RUN, ["zombie", "running"], counts)} ... />
 */
export function statusOptions<K extends string>(
  map: Record<K, StatusLook>,
  values: readonly K[],
  /** Facet counts; a value missing from them counts 0. */
  counts?: Partial<Record<K, number>>
) {
  return values.map((value) => {
    const look = statusOf(map, value)
    return {
      value,
      text: look.label,
      label: <StatusText look={look} />,
      ...(counts ? { count: counts[value] ?? 0 } : undefined),
    }
  })
}

/** The pill shape every status / level / verdict badge shares. */
export const PILL_CLASS =
  "inline-flex h-(--pill-h) w-fit shrink-0 items-center gap-1 rounded-full border px-(--pill-px) text-(length:--pill-text) leading-(--pill-leading) font-medium whitespace-nowrap transition-[background-color,border-color] duration-150"

export function StatusBadge({
  look,
  children,
  className,
  title,
  size,
}: {
  look: StatusLook
  size?: BadgeSize
  /** Replaces the label, e.g. a count. Pass `title` so it still reads aloud. */
  children?: React.ReactNode
  className?: string
  title?: string
}) {
  const Icon = look.busy ? Loader2Icon : (look.icon ?? TONE_ICON[look.tone])
  return (
    <span
      data-slot="badge"
      data-badge-size={size}
      title={title}
      className={cn(
        PILL_CLASS,
        "ps-[calc(var(--pill-px)-0.125rem)]",
        TONE_CLASS[look.tone],
        className
      )}
    >
      <Icon
        data-slot={look.busy ? "spinner" : undefined}
        className={cn(
          "size-(--pill-icon) shrink-0",
          look.busy && "animate-spin"
        )}
        aria-hidden
      />
      {title ? (
        <>
          <span aria-hidden>{children ?? look.label}</span>
          <span className="sr-only">{title}</span>
        </>
      ) : (
        <span>{children ?? look.label}</span>
      )}
    </span>
  )
}
