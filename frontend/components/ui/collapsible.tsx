"use client"

import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { cn } from "cn"

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
  )
}

function CollapsibleContent({
  className,
  children,
  ...props
}: CollapsiblePrimitive.Panel.Props) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      // Local edit: overflow-y-clip keeps horizontal focus rings visible while the 4px vertical halo buffer
      // (-my-1 on Panel / py-1 on inner div) preserves flush top/bottom focus rings at identical resting height.
      className="-my-1 h-(--collapsible-panel-height) overflow-y-clip transition-[height,opacity,margin] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] data-starting-style:my-0 data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:my-0 data-ending-style:h-0 data-ending-style:opacity-0"
      {...props}
    >
      <div className={cn("min-w-0 py-1", className)}>{children}</div>
    </CollapsiblePrimitive.Panel>
  )
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
