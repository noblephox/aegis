import {
  Children,
  cloneElement,
  createElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react"

import { CutText, isMissing } from "@/components/kit/cut-text"
import { EntityChip } from "@/components/kit/entity-chip"
import { Meter } from "@/components/kit/meter"
import { NameLine } from "@/components/kit/name-line"
import { NameStack } from "@/components/kit/name-stack"
import { OverflowList } from "@/components/kit/overflow-list"
import { RowMenu } from "@/components/kit/row-menu"
import { BigNumber } from "@/components/kit/stat"
import { StatusBadge } from "@/components/kit/status-badge"
import { Tag } from "@/components/kit/tag"
import { RelativeTime, Time } from "@/components/kit/time"
import { AGO_MAX_DAYS, compact, DASH } from "@/lib/format"
import { textWidth, type TextLook } from "@/lib/text-width"

/** The most that the quiet line of a NameStack asks for. */
const NOTE_PX = 200
/** And its name: one very long one must not take the room of all other rows. */
const NAME_PX = 320

/**
 * How wide a cell's content is on one line, worked out from its React
 * elements while rendering: no DOM, so the server's first paint already has
 * the column widths (components/kit/table-columns.ts).
 *
 * It knows text, plain elements (their font and spacing classes), and what
 * the kit puts in cells: Tag, StatusBadge, EntityChip and a panel's own
 * Chip, NameLine, NameStack, Time, inline Meter, OverflowList. Any other component is
 * unknown (null): its column then keeps the width its author gave it.
 */
export function contentWidth(
  node: ReactNode,
  look: TextLook = CELL_TEXT
): number | null {
  if (node === null || node === undefined || typeof node === "boolean") return 0
  if (typeof node === "string" || typeof node === "number")
    return textWidth(String(node), look)
  if (Array.isArray(node)) return sum(node, look, 0)
  if (!isValidElement(node)) return null
  const props = node.props as Props
  const { type } = node
  if (type === Fragment) return contentWidth(props.children, look)
  if (typeof type === "string") return hostWidth(props, look)
  if (type === CutText)
    return hostWidth(
      isMissing(props.children) ? { ...props, children: DASH } : props,
      look
    )
  if (type === Tag)
    return plus(
      contentWidth(props.children, {
        size: 12,
        medium: true,
        mono: Boolean(props.mono),
      }),
      props.variant === "dashed" ? 4 : 20 // pill px (16) + border (2) + subpixel slack (2)
    )
  if (type === StatusBadge) {
    const status = props.look as { label?: string } | undefined
    return plus(
      contentWidth((props.children ?? status?.label) as ReactNode, {
        size: 12,
        medium: true,
      }),
      34 // icon, gap, padding and border
    )
  }
  if (type === EntityChip) return chipWidth(props, Boolean(props.mono))
  const entities = (type as { entityDefs?: EntityDefs }).entityDefs
  if (entities) {
    const to = props.to as { kind: string } | undefined
    const mono = props.mono ?? (to && entities[to.kind]?.mono)
    return chipWidth(props, Boolean(mono))
  }
  if (type === NameLine) {
    const name = { size: 14, medium: true, mono: Boolean(props.mono) }
    const parts: [ReactNode, TextLook][] = [
      [props.leading as ReactNode, look],
      [props.children, name],
      [props.secondary as ReactNode, { size: 12, mono: true }],
      [props.trailing as ReactNode, look],
    ]
    let width = 0
    for (const [part, font] of parts) {
      const partWidth = contentWidth(part, font)
      if (partWidth === null) return null
      if (partWidth > 0) width += partWidth + (width > 0 ? 6 : 0)
    }
    return width
  }
  if (type === NameStack) {
    const note = contentWidth(props.note as ReactNode, { size: 12 })
    const own = contentWidth(
      createElement(NameLine, { ...props, className: undefined } as never),
      look
    )
    // The name has its room; a long note is cut before it takes that of other columns.
    return note === null || own === null
      ? null
      : Math.max(Math.min(own, NAME_PX), Math.min(note, NOTE_PX))
  }
  // A time's width is its shape's, not this minute's: "4m ago" must not move
  // the columns when it becomes "14m ago". The shape is the one this date
  // takes: with the year when it is not now's, a date for an old "ago".
  if (type === Time || type === RelativeTime) {
    const mode =
      type === RelativeTime ? "ago" : ((props.mode as string) ?? "slot")
    const font = withClasses(look, props.className)
    return textWidth(timeShape(mode, props.iso), font)
  }
  if (type === Meter && props.variant === "inline") {
    const rest =
      props.max === 100 && !props.format ? 32 + 6 + 32 : 32 + 6 + 64
    if (Boolean(props.hideLabel)) return rest
    const labelWidth = contentWidth(props.label as ReactNode, { size: 12 })
    if (labelWidth === null) return null
    return Math.min(112, Math.max(32, labelWidth)) + 6 + rest
  }
  if (type === RowMenu) return 28
  if (type === BigNumber) {
    const prefix = typeof props.prefix === "string" ? props.prefix : ""
    const suffix = typeof props.suffix === "string" ? props.suffix : ""
    const font = withClasses(look, props.className)
    return textWidth(
      `${prefix}${compact(props.value as number | null | undefined)}${suffix}`,
      font
    )
  }
  if (type === OverflowList) {
    const items = Children.toArray(props.children)
    if (!items.length) return contentWidth(props.empty as ReactNode, look)
    // It folds: the first item whole, and "+N more".
    return plus(contentWidth(items[0], look), items.length > 1 ? 72 : 0)
  }
  return null
}

/**
 * How much of a cell has to show whole: an identifier (mono text, a mono name
 * with its id), a chip, or a link to another entity. Text and labels hold
 * nothing (0), nor does an OverflowList, which folds what does not fit. The
 * table drops a less important column before it cuts this (table-columns.ts).
 */
export function keptWidth(
  node: ReactNode,
  look: TextLook = CELL_TEXT
): number {
  if (typeof node === "string" || typeof node === "number")
    return look.mono ? textWidth(String(node), look) : 0
  if (Array.isArray(node))
    return node.some((child) => keptWidth(child, look) > 0)
      ? (contentWidth(node, look) ?? 0)
      : 0
  if (!isValidElement(node)) return 0
  const props = node.props as Props
  const { type } = node
  if (type === EntityChip || (type as { entityDefs?: EntityDefs }).entityDefs)
    return contentWidth(node, look) ?? 0
  if (type === NameLine) {
    if (!props.mono) return keptWidth(props.children, look)
    const name = cloneElement(node as ReactElement<Props>, { trailing: null })
    return contentWidth(name, look) ?? 0
  }
  if (type !== Fragment && type !== CutText && typeof type !== "string") return 0
  const holds =
    keptWidth(props.children, withClasses(look, props.className)) > 0
  return holds ? (contentWidth(node, look) ?? 0) : 0
}

/** A label over a figure (the `kicker` utility: 11px capitals, 0.055em apart). */
export function kickerWidth(label: string): number {
  return (
    textWidth(label.toUpperCase(), { size: 11, medium: true }) +
    label.length * 0.605
  )
}

type Props = { children?: ReactNode; className?: string } & Record<
  string,
  unknown
>
type EntityDefs = Record<string, { mono?: boolean } | undefined>

/** A table cell's own text. */
export const CELL_TEXT: TextLook = { size: 14 }

const TIME_SHAPE: Record<string, string> = {
  ago: "00m ago",
  day: "28 Nov",
  slot: "28 Nov 00:00",
  stamp: "2000-00-00 00:00:00Z",
}
const YEAR = " 2000"

/**
 * The `now` (epoch ms; NaN: unknown) times are measured against: the
 * panel's (AshyProvider), set by `measuringAt` around a table's measure.
 * Unknown, `Time` prints the year, so the shape has it too.
 */
let measureNow = Number.NaN

/**
 * Runs `measure` with times shaped against `now` (the panel's ISO `now`, or
 * null). Synchronous, so a render on the server never sees another's `now`.
 */
export function measuringAt<T>(now: string | null, measure: () => T): T {
  const before = measureNow
  measureNow = now ? Date.parse(now) : Number.NaN
  try {
    return measure()
  } finally {
    measureNow = before
  }
}

/** The widest text `<Time mode={mode} iso={iso}>` prints (lib/format.ts). */
function timeShape(mode: string, iso: unknown): string {
  if (mode === "stamp") return TIME_SHAPE.stamp
  const at = typeof iso === "string" ? Date.parse(iso) : Number.NaN
  if (!Number.isFinite(at)) return TIME_SHAPE[mode] ?? TIME_SHAPE.slot
  const otherYear =
    !Number.isFinite(measureNow) ||
    new Date(at).getUTCFullYear() !== new Date(measureNow).getUTCFullYear()
  const day = TIME_SHAPE.day + (otherYear ? YEAR : "")
  if (mode === "day") return day
  if (mode === "ago") {
    // ago() is a date from AGO_MAX_DAYS away; unknown `now` prints "—".
    const far =
      Number.isFinite(measureNow) &&
      Math.abs(measureNow - at) >= AGO_MAX_DAYS * 86_400_000
    return far ? day : TIME_SHAPE.ago
  }
  return `${day} 00:00`
}

function plus(width: number | null, more: number): number | null {
  return width === null ? null : width + more
}

/** Children side by side, `gap` px apart. */
function sum(node: ReactNode, look: TextLook, gap: number): number | null {
  let width = 0
  for (const child of Children.toArray(node)) {
    const childWidth = contentWidth(child, look)
    if (childWidth === null) return null
    if (childWidth > 0) width += childWidth + (width > 0 ? gap : 0)
  }
  return width
}

/** A chip: icon, name, trailing text, arrow (entity-chip.tsx). */
function chipWidth(props: Props, mono: boolean): number | null {
  const name = contentWidth(props.children, { size: 12, medium: true, mono })
  const trailing = contentWidth(props.trailing as ReactNode, {
    size: 12,
    medium: true,
  })
  if (name === null || trailing === null) return null
  return name + (trailing > 0 ? trailing + 4 : 0) + 46
}

/** The text look inside an element with these classes. */
function withClasses(look: TextLook, className: string | undefined): TextLook {
  if (!className) return look
  const next = { ...look }
  for (const token of className.split(/\s+/)) {
    if (token === "font-mono") next.mono = true
    else if (token === "font-sans") next.mono = false
    else if (/^font-(medium|semibold|bold)$/.test(token)) next.medium = true
    else if (token === "text-xs") next.size = 12
    else if (token === "text-sm") next.size = 14
    else if (token === "text-base") next.size = 16
    else {
      const size = /^text-\[(\d+(?:\.\d+)?)px\]$/.exec(token)
      if (size) next.size = Number(size[1])
    }
  }
  return next
}

const BLOCKS = /^(div|p|ul|ol|li|dl|section|article|pre|h[1-6])$/

/** A plain element: its children in a row, or stacked when they are blocks. */
function hostWidth(props: Props, look: TextLook): number | null {
  const tokens = (props.className ?? "").split(/\s+/)
  if (tokens.includes("sr-only") || props.hidden) return 0
  const font = withClasses(look, props.className)
  let padding = 0
  let gap = 0
  for (const token of tokens) {
    const spacing = /^(px|p|pl|pr|gap|gap-x)-(\d+(?:\.\d+)?)$/.exec(token)
    if (!spacing) continue
    const px = Number(spacing[2]) * 4
    if (spacing[1].startsWith("gap")) gap = px
    else padding += spacing[1] === "px" || spacing[1] === "p" ? 2 * px : px
  }
  const isRow =
    (tokens.includes("flex") || tokens.includes("inline-flex")) &&
    !tokens.includes("flex-col")
  if (isRow) return plus(sum(props.children, font, gap), padding)
  const children = Children.toArray(props.children)
  const stacked =
    tokens.includes("grid") ||
    tokens.includes("flex-col") ||
    children.some(
      (child) =>
        isValidElement(child) &&
        typeof child.type === "string" &&
        BLOCKS.test(child.type)
    )
  if (!stacked) return plus(sum(props.children, font, 0), padding)
  let widest = 0
  for (const child of children) {
    const width = contentWidth(child, font)
    if (width === null) return null
    widest = Math.max(widest, width)
  }
  return widest + padding
}
