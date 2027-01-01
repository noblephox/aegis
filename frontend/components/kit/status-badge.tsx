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
 * The look of a tone on a pill or a round icon tile, for every part that has
 * one (docs/COLOR.md "What is well is quiet"). What asks for a look (`warn`,
 * `danger`, `info`) wears its colour with a matching hairline edge, softer in Dark. What is
 * well (`ok`: Normal, Active, Enabled) wears the neutral pill, and only its
 * icon is green.
 */
export const TONE_CLASS: Record<Tone, string> = {
  ok: "border-pill-line bg-pill bg-clip-border text-foreground [&>svg]:text-ok-pill-icon",
  warn: "border-warn-pill-line bg-warn-pill bg-clip-border text-warn-fg",
  danger:
    "border-danger-pill-line bg-danger-pill bg-clip-border text-danger-fg",
  info: "border-info-pill-line bg-info-pill bg-clip-border text-info-fg",
  neutral: "border-pill-line bg-pill bg-clip-border text-foreground",
}

export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-chart-ok",
  warn: "bg-chart-warn",
  danger: "bg-chart-danger",
  info: "bg-chart-info",
  neutral: "bg-muted-foreground",
}

export const TONE_ICON: Record<Tone, LucideIcon> = {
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
export const TONE_INK: Record<Tone, string> = {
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

/** Cut only at its end: the label's box is as low as its capitals, and `truncate` would cut a "g" too. */
const LABEL_CLASS = "min-w-0 overflow-x-clip text-ellipsis"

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
          <span aria-hidden className={LABEL_CLASS}>
            {children ?? look.label}
          </span>
          <span className="sr-only">{title}</span>
        </>
      ) : (
        <span className={LABEL_CLASS}>{children ?? look.label}</span>
      )}
    </span>
  )
}
