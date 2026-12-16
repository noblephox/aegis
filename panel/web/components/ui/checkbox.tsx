"use client"

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"
import { cn } from "cn"
import { CheckIcon, MinusIcon } from "lucide-react"

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        // Local edit: an unchecked box answers the pointer (edge and fill), like every other pressable.
        "bg-control peer group/checkbox relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-box-line transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none hover:not-data-disabled:not-data-readonly:data-unchecked:border-box-line-hover hover:not-data-disabled:not-data-readonly:data-unchecked:bg-control-hover group-has-disabled/field:opacity-50 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo group-has-[:focus-visible]/field-label:focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger-line data-indeterminate:border-transparent data-indeterminate:bg-primary data-indeterminate:text-primary-foreground data-checked:border-transparent data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-transparent",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        keepMounted
        className="pointer-events-none grid place-content-center text-current transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-ending-style:scale-50 data-ending-style:opacity-0 data-starting-style:scale-50 data-starting-style:opacity-0 data-unchecked:scale-50 data-unchecked:opacity-0 [&>svg]:size-3.5"
      >
        {/* Local edit: indeterminate (a table's page checkbox) draws a dash. */}
        <CheckIcon className="col-start-1 row-start-1 scale-100 opacity-100 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-indeterminate/checkbox:scale-50 group-data-indeterminate/checkbox:opacity-0" />
        <MinusIcon className="col-start-1 row-start-1 scale-50 opacity-0 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-indeterminate/checkbox:scale-100 group-data-indeterminate/checkbox:opacity-100" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
