"use client"

import * as React from "react"
import { cn } from "cn"

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

function Table({ className, ...props }: React.ComponentProps<"table">) {
  // Local edit: a table wider than its frame scrolls inside it
  // (docs/DESIGN_GUIDELINES.md §5): then the frame is focusable and named (arrow keys
  // scroll it) and its overflowing edge(s) fade while more columns sit out of view.
  const ref = React.useRef<HTMLDivElement>(null)
  const [fade, setFade] = React.useState<"none" | "left" | "right" | "both">(
    "none"
  )
  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    const update = () => {
      raf = 0
      const wide = el.scrollWidth - el.clientWidth > 1
      if (!wide) {
        setFade("none")
        return
      }
      const left = el.scrollLeft > 0.5
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 0.5
      setFade(left && right ? "both" : left ? "left" : right ? "right" : "none")
    }
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update)
    }
    update()
    el.addEventListener("scroll", schedule, { passive: true })
    if (typeof ResizeObserver === "undefined")
      return () => {
        if (raf) window.cancelAnimationFrame(raf)
        el.removeEventListener("scroll", schedule)
      }
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      el.removeEventListener("scroll", schedule)
      observer.disconnect()
    }
  }, [])
  const scrolls = fade !== "none"
  return (
    <div
      ref={ref}
      data-slot="table-container"
      role={scrolls ? "region" : undefined}
      aria-label={
        scrolls
          ? `${props["aria-label"] ?? "Table"}, scrolls sideways`
          : undefined
      }
      tabIndex={scrolls ? 0 : undefined}
      className={cn(
        "relative w-full overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)]",
        fade === "right" && "scroll-fade-r",
        fade === "left" && "scroll-fade-l",
        fade === "both" && "scroll-fade-x"
      )}
    >
      <table
        data-slot="table"
        // Local edit: border-separate border-spacing-0 puts each row's 1px border-b
        // strictly in [height-1, height] identically across Chromium, WebKit, and Firefox.
        className={cn(
          "w-full border-separate border-spacing-0 caption-bottom text-sm",
          className
        )}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("bg-table-head [&>tr>th]:bg-table-head [&>tr>th]:border-b", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        "[&>tr>td]:border-b [&>tr:last-child>td]:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "bg-subtle font-medium [&>tr>td]:border-t [&>tr:last-child>td]:border-b-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Every data row lights up on hover (app/kit.css), so a long row is easy to
 * follow. A row that opens something adds `row-host` + a RowLink
 * (components/kit/row-link.tsx): it also shows the hand cursor.
 */
function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] has-[[aria-expanded=true]]:bg-table-hover data-[active=true]:[&>td:first-child]:shadow-[inset_2px_0_0_var(--primary-edge)]",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-9 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-foreground first:pl-(--surface-pad) last:pr-(--surface-pad) data-[cell=select]:pr-0 pointer-coarse:h-10",
        className
      )}
      {...props}
    />
  )
}

/**
 * Regular rows are 44px including the row's 1px border-b (docs/DESIGN_GUIDELINES.md §6):
 * the 1px border takes one pixel of the row, and the 24px line
 * (the chip line) sits in the middle of the other 43 (`--row-pad-y`, derived
 * in kit.css, the same above and below), so in a middle-aligned row
 * every item sits on the row's centre. Top-aligned
 * (multiline) rows add `leading-6` (ListTable does) so every cell's FIRST
 * line is that 24px line and shares one centre line, whatever is on it.
 * A cell holding a RowMenu (⋯) is always middle-aligned.
 */
function TableCell({
  className,
  children,
  ...props
}: React.ComponentProps<"td"> & { "data-cell"?: string }) {
  const autoCell =
    props["data-cell"] === undefined &&
    (typeof children === "string" || typeof children === "number")
      ? "text"
      : undefined
  return (
    <td
      data-slot="table-cell"
      data-cell={autoCell}
      className={cn(
        "h-(--row-h) px-3 pt-(--row-pad-top) pb-(--row-pad-bottom) align-middle whitespace-nowrap first:pl-(--surface-pad) last:pr-(--surface-pad) data-[cell=menu]:pl-0.5 data-[cell=menu]:align-middle! data-[cell=select]:pr-0",
        className
      )}
      {...props}
    >
      {children}
    </td>
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
