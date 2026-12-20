"use client"

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"

function Accordion({ className, ...props }: AccordionPrimitive.Root.Props) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn(
        "flex w-full flex-col in-data-[slot=card-content]:-mx-(--card-spacing) in-data-[slot=card-content]:w-auto in-data-[slot=card-content]:first:-mt-(--card-spacing) in-data-[slot=card-content]:last:-mb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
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
        // Local edit: full-bleed card rows with zero row wash — hovering anywhere on the trigger highlights
        // the trailing size-7 ghost chevron pill (matching Ashy icon buttons) so open headers never slice
        // across expanded bodies with a hard edge; rotating single chevron and narrow transition-colors.
        className={cn(
          "group/accordion-trigger relative -mx-1.5 flex flex-1 cursor-pointer items-center justify-between gap-3 rounded-lg border-0 px-1.5 py-2.5 text-left font-heading text-sm font-medium transition-colors duration-150 outline-none not-disabled:not-aria-disabled:hover:text-foreground not-disabled:not-aria-disabled:hover:**:data-[slot=accordion-trigger-indicator]:bg-hover not-disabled:not-aria-disabled:hover:**:data-[slot=accordion-trigger-indicator]:text-foreground focus-visible:ring-3 focus-visible:ring-halo in-data-[slot=card-content]:mx-0 in-data-[slot=card-content]:rounded-none in-data-[slot=card-content]:px-(--card-spacing) in-data-[slot=card-content]:py-3.5 in-data-[slot=card-content]:group-first/accordion-item:pt-4 in-data-[slot=card-content]:group-last/accordion-item:not-aria-expanded:pb-4 in-data-[slot=card-content]:focus-visible:ring-2 in-data-[slot=card-content]:focus-visible:ring-ring in-data-[slot=card-content]:focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity)",
          className
        )}
        {...props}
      >
        {children}
        <span
          data-slot="accordion-trigger-indicator"
          aria-hidden="true"
          className="pointer-events-none -my-1.5 ml-auto flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150"
        >
          <ChevronDownIcon
            data-slot="accordion-trigger-icon"
            className="pointer-events-none size-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-aria-expanded/accordion-trigger:rotate-180"
          />
        </span>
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
      // overflow-y-clip keeps horizontal focus rings visible while the 4px vertical halo buffer (-my-1 / pt-1 pb-3.5)
      // preserves flush top/bottom focus rings without changing resting layout height.
      className="-my-1 h-(--accordion-panel-height) overflow-y-clip text-sm transition-[height,opacity,margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] data-starting-style:my-0 data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:my-0 data-ending-style:h-0 data-ending-style:opacity-0"
      {...props}
    >
      <div
        className={cn(
          // Local edit: space between paragraphs only, so a `gap` on the content is not doubled.
          "pt-1 pb-3.5 in-data-[slot=card-content]:px-(--card-spacing) in-data-[slot=card-content]:pb-4.5 in-data-[slot=card-content]:group-last/accordion-item:pb-5 [&_p+p]:mt-4",
          className
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
