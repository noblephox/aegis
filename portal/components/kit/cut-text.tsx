"use client"

import { DASH } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * A native tooltip only when it tells you something: the element's full text
 * while that text is cut off (truncated), and nothing when it is readable.
 * A tooltip that repeats what is already on screen is noise.
 *
 * Pointer handler, for an element that already truncates:
 *
 *   <BreadcrumbPage className="truncate" onPointerEnter={titleWhenCut(label)}>
 */
export function titleWhenCut(text: string | undefined) {
  return (event: React.PointerEvent<HTMLElement>) => {
    const el = event.currentTarget
    const isCut =
      el.scrollWidth > el.clientWidth + 1 ||
      el.scrollHeight > el.clientHeight + 1
    if (text && isCut) el.title = text
    else el.removeAttribute("title")
  }
}

/** The text or explicit title under the pointer, if cut or titled: what its tooltip should say. */
function cutTextAt(event: React.PointerEvent<HTMLElement>): string | null {
  for (const hit of document.elementsFromPoint(event.clientX, event.clientY)) {
    const scope = hit.closest("th, td, .row-host")
    if (!scope || !event.currentTarget.contains(scope)) continue
    for (
      let el: Element | null = hit;
      el && el !== scope;
      el = el.parentElement
    ) {
      if (el.hasAttribute("data-row-link")) continue
      const explicit = el.getAttribute("title")
      if (explicit && !el.hasAttribute("data-cut-title")) return explicit
      const hCut = el.scrollWidth > el.clientWidth + 1
      const vPossible = el.scrollHeight > el.clientHeight + 4
      if (!hCut && !vPossible) continue
      const style = getComputedStyle(el)
      if (style.overflowX === "visible") continue
      if (hCut) {
        return el.getAttribute("data-cut-text") || el.textContent
      }
      const clamp = Number.parseInt(style.webkitLineClamp, 10)
      if (clamp > 0) {
        const lineHeight = Number.parseFloat(style.lineHeight)
        const verticalSlack = Number.isFinite(lineHeight)
          ? Math.max(4, lineHeight * 0.85)
          : 4
        if (el.scrollHeight > el.clientHeight + verticalSlack) {
          return el.getAttribute("data-cut-text") || el.textContent
        }
      }
    }
  }
  return null
}

let lastCutTarget: EventTarget | null = null
let lastCutX = -1
let lastCutY = -1

/**
 * Cut text anywhere in a table's body shows in full as a tooltip, though a
 * row's link lies over all of it: the link borrows the title while the
 * pointer is over the cut text. Pointer only; a link's name does not change.
 * Chips say their own (`titleWhenCut`).
 *
 *   <TableBody {...cutTextTitles}>
 */
export const cutTextTitles = {
  onPointerMove(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || event.buttons) return
    if (
      event.target === lastCutTarget &&
      Math.abs(event.clientX - lastCutX) < 4 &&
      Math.abs(event.clientY - lastCutY) < 4
    ) {
      return
    }
    lastCutTarget = event.target
    lastCutX = event.clientX
    lastCutY = event.clientY
    const target = event.target as HTMLElement
    const holder = target.closest<HTMLElement>(
      "[data-row-link], [data-slot='tag'], [data-slot='badge'], th, td, .row-host"
    )
    if (!holder || target.closest('[title]:not([data-cut-title])')) return
    const text = cutTextAt(event)
    if (text) {
      if (holder.title !== text) holder.title = text
      holder.dataset.cutTitle = ""
    } else if (holder.dataset.cutTitle !== undefined) {
      holder.removeAttribute("title")
      delete holder.dataset.cutTitle
    }
  },
  onPointerOut(event: React.PointerEvent<HTMLElement>) {
    lastCutTarget = null
    const holder = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-cut-title]"
    )
    if (!holder || holder.contains(event.relatedTarget as Node | null)) return
    holder.removeAttribute("title")
    delete holder.dataset.cutTitle
  },
}

/** A `<ul>` with `cutTextTitles` wired, safe to render from Server Components. */
export function CutTextList({
  children,
  ...props
}: React.ComponentPropsWithoutRef<"ul">) {
  return (
    <ul {...cutTextTitles} {...props}>
      {children}
    </ul>
  )
}

/**
 * One line of text that truncates, with its full text in a tooltip only while
 * it is cut. Server Components can render it (`as` is a tag name). No text
 * (null, undefined, "") is "—", the kit's missing value, never a blank.
 *
 *   <CutText className="text-xs text-muted-foreground">{label}</CutText>
 *   <CutText as="dt" text={label}>{label}</CutText>
 */
export function CutText({
  as: Tag = "span",
  text,
  className,
  children,
  ...props
}: {
  as?: "span" | "dt" | "dd" | "p" | "div"
  /** The full text, when `children` is not a plain string. */
  text?: string
  className?: string
  /** The text; missing (null, undefined, "") shows "—". */
  children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  const full =
    text ??
    (typeof children === "string"
      ? children
      : typeof children === "number"
        ? String(children)
        : undefined)
  return (
    <Tag
      data-slot="cut-text"
      data-cut-text={full}
      className={cn("block min-w-0 truncate", className)}
      onPointerEnter={titleWhenCut(full)}
      {...props}
    >
      {isMissing(children) ? DASH : children}
    </Tag>
  )
}

/** A cell or line part with nothing in it: null, undefined, false or "". */
export function isMissing(node: React.ReactNode): boolean {
  return node === null || node === undefined || node === false || node === ""
}
