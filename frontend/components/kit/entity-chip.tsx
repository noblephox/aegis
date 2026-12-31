import { ArrowRightIcon, type LucideIcon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { IntentLink } from "@/components/kit/row-link"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

/**
 * THE way to navigate to another entity or section from inside a page.
 * Nothing that looks like plain text is ever clickable (docs/DESIGN_GUIDELINES.md, "No
 * clickable text"): a link is a Button, a LinkButton, an EntityChip, a whole
 * row (RowLink), a sidebar item or a tab. ESLint forbids a bare `next/link`
 * anywhere else (eslint.config.mjs).
 *
 * The kit knows no entity kinds. A panel names its own once, with
 * `defineEntities` (e.g. in `lib/entities.ts`), and gets a typed chip:
 *
 *   export const entities = defineEntities({
 *     project: { icon: FolderIcon, href: (p: { slug: string }) => `/projects/${p.slug}`, mono: true },
 *     user: { icon: UserIcon, href: (p: { id: number }) => `/users/${p.id}` },
 *   })
 *   export const Chip = entities.Chip
 *
 *   <Chip to={{ kind: "project", slug: "billing" }}>billing</Chip>
 *   <EntityChip icon={ListIcon} href="/jobs?state=failed">Failed jobs</EntityChip>
 */

/** One entity kind: the sidebar icon of the place it opens, and its URL. */
export type EntityDef<P> = {
  icon: LucideIcon
  href: (params: P) => string
  /** Names of this kind are identifiers: drawn in the mono face. */
  mono?: boolean
}

/** `{ kind: "project", slug: "billing" }` for a registry `{ project: EntityDef<{ slug: string }> }`. */
export type EntityOf<M> = {
  [K in keyof M]: { kind: K } & M[K]
}[keyof M]

type ChipLook = {
  children: React.ReactNode
  /** Replaces the kind's icon (a status dot, say). */
  icon?: React.ReactNode
  title?: string
  /** An off / archived target: dashed and grey. */
  muted?: boolean
  mono?: boolean
  /** Extra muted text right after the name inside the chip (a count, "off"); never cut (the name is). */
  trailing?: React.ReactNode
  /** Runs before navigating (mark a notification read). */
  onClick?: () => void
  "aria-label"?: string
  className?: string
}

/**
 * A link to another entity: a bordered chip (`h-6`, `rounded-md`, `text-xs`)
 * with the entity's icon, its name, and a trailing arrow. Same look everywhere:
 * table cells, prose, cards, toasts, empty states. One line, always 24px: a
 * long name is cut, never wrapped, and the tooltip carries the whole of it.
 */
export function EntityChip({
  children,
  href,
  icon,
  title,
  muted = false,
  mono = false,
  trailing,
  onClick,
  "aria-label": ariaLabel,
  className,
}: Omit<ChipLook, "icon"> & {
  href: string
  /** The kind's icon, or a ReactNode that replaces it. */
  icon: LucideIcon | React.ReactNode
}) {
  // What the name's tooltip says while the name is cut off. A `title` the
  // caller passes is theirs: it says something else, and always shows.
  const fullTitle =
    title ??
    (typeof children === "string"
      ? typeof trailing === "string" || typeof trailing === "number"
        ? `${children} ${trailing}`
        : children
      : undefined)
  const Icon = isComponent(icon) ? icon : null
  const safe = safeHref(href)
  const body = (
    <>
      {Icon ? (
        <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        (icon as React.ReactNode)
      )}
      {/* The full name is a tooltip only while the name is cut off. */}
      <CutText
        text={fullTitle}
        // A mono name is an identifier: page translation must not touch it.
        translate={mono ? "no" : undefined}
        className={cn(
          // Any <wbr> in the name is switched off: a chip is one line.
          "min-w-0 [&_wbr]:hidden",
          mono && "font-mono"
        )}
      >
        {children}
      </CutText>
      {trailing ? (
        <span className="shrink-0 font-sans text-muted-foreground tabular-nums">
          {trailing}
        </span>
      ) : null}
    </>
  )
  if (!safe) {
    return (
      <span
        title={title}
        aria-label={ariaLabel}
        data-slot="entity-chip"
        className={cn(
          "inline-flex h-6 w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-pill-line bg-pill bg-clip-border px-1.5 align-middle text-xs leading-4 font-medium whitespace-nowrap text-foreground transition-[background-color,border-color] duration-150",
          muted && "border-dashed text-muted-foreground",
          className
        )}
      >
        {body}
      </span>
    )
  }
  return (
    // Prefetches on hover or focus, not on sight: chips fill polled tables.
    <IntentLink
      href={safe}
      title={title}
      aria-label={ariaLabel}
      onClick={onClick}
      data-slot="entity-chip"
      className={cn(
        // Touch: the 24px chip keeps its look, with a 40px hit area.
        "group/chip touch-hit relative inline-flex h-6 w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-action-line bg-chip bg-clip-border px-1.5 align-middle text-xs leading-4 font-medium whitespace-nowrap text-foreground no-underline transition-colors outline-none hover:bg-control-hover focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo",
        muted && "border-dashed text-muted-foreground hover:text-foreground",
        className
      )}
    >
      {body}
      <ArrowRightIcon
        className="size-3 shrink-0 text-muted-foreground transition-colors group-hover/chip:text-foreground"
        aria-hidden
      />
    </IntentLink>
  )
}

function isComponent(value: unknown): value is LucideIcon {
  // Lucide icons are forwardRef objects; plain function components work too.
  return (
    typeof value === "function" ||
    (typeof value === "object" &&
      value !== null &&
      "$$typeof" in value &&
      "render" in value)
  )
}

/** Extracts the parameter shape for an `EntityDef` (zero-arg `() => string` resolves to empty object). */
export type EntityParams<D> =
  D extends EntityDef<infer P>
    ? unknown extends P
      ? Record<never, never>
      : P
    : never

/**
 * The panel's entity registry: `hrefFor`, `iconFor` and a `Chip` typed by
 * the kinds it defines. Call once at module level. Supports both parameterized
 * (`href: (p: { id: string }) => ...`) and zero-arg (`href: () => "/path"`)
 * entity definitions without explicit type arguments.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- infer per-kind parameter types including zero-arg () => string
export function defineEntities<const D extends Record<string, EntityDef<any>>>(
  defs: D
) {
  function hrefFor<K extends keyof D>(
    entity: { kind: K } & EntityParams<D[K]>
  ): string {
    return defs[entity.kind].href(entity)
  }
  function iconFor(kind: keyof D): LucideIcon {
    return defs[kind].icon
  }
  function Chip<K extends keyof D>({
    to,
    icon,
    mono,
    ...look
  }: ChipLook & { to: { kind: K } & EntityParams<D[K]> }) {
    const def = defs[to.kind]
    return (
      <EntityChip
        {...look}
        href={hrefFor(to)}
        icon={icon ?? def.icon}
        mono={mono ?? def.mono ?? false}
      />
    )
  }
  // What a table's column widths are worked out from (cell-width.ts).
  Chip.entityDefs = defs as Record<string, { mono?: boolean }>
  return { defs, hrefFor, iconFor, Chip }
}
