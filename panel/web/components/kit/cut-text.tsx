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
    if (text && el.scrollWidth > el.clientWidth + 1) el.title = text
    else el.removeAttribute("title")
  }
}

/** The text or explicit title under the pointer, if cut or titled: what its tooltip should say. */
function cutTextAt(event: React.PointerEvent<HTMLElement>): string | null {
  for (const hit of document.elementsFromPoint(event.clientX, event.clientY)) {
    const scope = hit.closest("td, .row-host")
    if (!scope || !event.currentTarget.contains(scope)) continue
    for (
      let el: Element | null = hit;
      el && el !== scope;
      el = el.parentElement
    ) {
      if (el.hasAttribute("data-row-link")) continue
      const explicit = el.getAttribute("title")
      if (explicit && !el.hasAttribute("data-cut-title")) return explicit
      const style = getComputedStyle(el)
      const clamp = Number.parseInt(style.webkitLineClamp, 10)
      const lineHeight = Number.parseFloat(style.lineHeight)
      const verticalSlack = Number.isFinite(lineHeight)
        ? Math.max(4, lineHeight * 0.85)
        : 4
      const cut =
        el.scrollWidth > el.clientWidth + 1 ||
        // A line-clamped box is cut downwards when at least one hidden line
        // overflows (text-box-trim leaves ~0.5 line of slack on unclipped text).
        (clamp > 0 && el.scrollHeight > el.clientHeight + verticalSlack)
      if (cut && style.overflowX !== "visible")
        return el.getAttribute("data-cut-text") || el.textContent
    }
  }
  return null
}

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
    const target = event.target as HTMLElement
    const holder = target.closest<HTMLElement>("[data-row-link], td")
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
    const holder = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-cut-title]"
    )
    if (!holder || holder.contains(event.relatedTarget as Node | null)) return
    holder.removeAttribute("title")
    delete holder.dataset.cutTitle
  },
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
  const full = text ?? (typeof children === "string" ? children : undefined)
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
