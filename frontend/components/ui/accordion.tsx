"use client"

import { useCallback, useRef, useState } from "react"
import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

/** The values of a list's own items that can be opened, in their order. */
function itemValues(root: HTMLElement | null) {
  return [
    ...(root?.querySelectorAll<HTMLElement>(
      '[data-slot="accordion-item"][data-value]:not([data-disabled])'
    ) ?? []),
  ]
    .filter((item) => item.closest('[data-slot="accordion"]') === root)
    .map((item) => item.dataset.value!)
}

/**
 * Local edit: `allClosed={false}` keeps one item open, for a list in a frame
 * that has its height anyway (a card beside another one): closed, it would only
 * leave an empty space. Opening an item closes the open one as ever; closing it
 * opens the next, after the last the first. Give each item a string `value`,
 * and the list a `defaultValue`, so the served page has it open.
 */
function Accordion({
  className,
  allClosed = true,
  value,
  defaultValue,
  onValueChange,
  ref,
  ...props
}: AccordionPrimitive.Root.Props & {
  /** May every item be closed at once? */
  allClosed?: boolean
}) {
  const root = useRef<HTMLDivElement | null>(null)
  const [own, setOwn] = useState(defaultValue ?? [])
  const open = value ?? own

  const setRoot = useCallback(
    (node: HTMLDivElement | null) => {
      root.current = node
      if (typeof ref === "function") return ref(node)
      if (ref) ref.current = node
    },
    [ref]
  )

  // None is open although one has to be (no `defaultValue`, or the open item
  // left the list): the first.
  useIsomorphicLayoutEffect(() => {
    if (allClosed || value) return
    const items = itemValues(root.current)
    if (items.length && !items.some((item) => own.includes(item)))
      setOwn([items[0]])
  })

  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      ref={setRoot}
      value={open}
      onValueChange={(next, details) => {
        let opened = next
        if (!allClosed && !next.length) {
          const items = itemValues(root.current)
          const after = items[(items.indexOf(open[0]) + 1) % items.length]
          if (after === undefined || after === open[0]) return
          opened = [after]
        }
        onValueChange?.(opened, details)
        if (!details.isCanceled) setOwn(opened)
      }}
      // Local edit: under a card's title a line stands over the first item, 8px further down, or its
      // fill would begin right under the title's letters.
      className={cn(
        "flex w-full flex-col [--first-item-pt:var(--card-spacing)] in-data-[slot=card-content]:-mx-(--card-spacing) in-data-[slot=card-content]:w-auto in-data-[slot=card-content]:first:-mt-(--card-spacing) in-data-[slot=card-content]:last:-mb-(--card-spacing) [[data-slot=card-header]+[data-slot=card-content]>&]:first:mt-[calc(0.5rem-var(--card-spacing))] [[data-slot=card-header]+[data-slot=card-content]>&]:first:border-t [[data-slot=card-header]+[data-slot=card-content]>&]:first:[--first-item-pt:0.875rem]",
        className
      )}
      {...props}
    />
  )
}

function AccordionItem({
  className,
  value,
  ...props
}: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      data-value={typeof value === "string" ? value : undefined}
      value={value}
      className={cn("group/accordion-item not-last:border-b", className)}
      {...props}
    />
  )
}

function AccordionTrigger({
  className,
  children,
  ...props
}: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        // Local edit: the whole header is the button, so all of it lights up, in a card from edge to edge
        // like a table row; the chevron is only a sign. Its padding is the same open and closed: what
        // changes at once while the panels glide makes the card jump.
        className={cn(
          "group/accordion-trigger relative -mx-1.5 flex flex-1 cursor-pointer items-center justify-between gap-3 rounded-lg border-0 px-1.5 py-2.5 text-left font-heading text-sm font-medium transition-colors duration-150 outline-none not-in-data-[slot=card-content]:not-disabled:not-aria-disabled:hover:bg-hover focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) in-data-[slot=card-content]:mx-0 in-data-[slot=card-content]:rounded-none in-data-[slot=card-content]:px-(--card-spacing) in-data-[slot=card-content]:py-3.5 in-data-[slot=card-content]:group-first/accordion-item:pt-(--first-item-pt) in-data-[slot=card-content]:group-last/accordion-item:pb-(--card-spacing) in-data-[slot=card-content]:not-disabled:not-aria-disabled:hover:bg-table-hover in-data-[slot=card-content]:focus-visible:ring-2 in-data-[slot=card-content]:focus-visible:ring-ring in-data-[slot=card-content]:focus-visible:ring-inset aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity)",
          className
        )}
        {...props}
      >
        {children}
        <ChevronDownIcon
          data-slot="accordion-trigger-icon"
          aria-hidden="true"
          className="pointer-events-none ml-auto size-4 shrink-0 text-muted-foreground transition-[color,rotate] duration-200 ease-out group-not-disabled/accordion-trigger:group-not-aria-disabled/accordion-trigger:group-hover/accordion-trigger:text-foreground group-aria-expanded/accordion-trigger:rotate-180"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({
  className,
  children,
  ...props
}: AccordionPrimitive.Panel.Props) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      // Local edit: Base UI height + opacity transition directly on Panel (no tw-animate-css fill-mode gap);
      // overflow-y-clip keeps horizontal focus rings visible while the 4px vertical halo buffer (-my-1)
      // preserves flush top/bottom focus rings without changing resting layout height.
      className="-my-1 h-(--accordion-panel-height) overflow-y-clip text-sm transition-[height,opacity,margin] duration-200 ease-out data-ending-style:my-0 data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:my-0 data-starting-style:h-0 data-starting-style:opacity-0"
      {...props}
    >
      <div
        className={cn(
          // Local edit: 4px under the header's fill (2px under the last one's, which is 2px taller), and space
          // between paragraphs only, so a `gap` on the content is not doubled.
          "pt-2 pb-3.5 in-data-[slot=card-content]:px-(--card-spacing) in-data-[slot=card-content]:pb-4.5 in-data-[slot=card-content]:group-last/accordion-item:pt-[calc(1.375rem-var(--card-spacing))] in-data-[slot=card-content]:group-last/accordion-item:pb-[calc(var(--card-spacing)+0.25rem)] [&_p+p]:mt-4",
          className
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
