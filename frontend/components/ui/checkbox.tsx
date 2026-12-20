"use client"

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"
import { cn } from "cn"
import { CheckIcon, MinusIcon } from "lucide-react"

import { useFieldLabelId } from "@/components/ui/field"

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  const ariaLabelledBy = useFieldLabelId(
    props.id,
    props["aria-label"],
    props["aria-labelledby"]
  )
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        // Local edit: an unchecked box answers the pointer (edge and fill); checked boxes hover to primary-hover and use offset outline focus.
        "bg-control bg-clip-padding peer group/checkbox relative flex size-4 shrink-0 items-center justify-center rounded-(--radius-checkbox) border border-box-line transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none hover:not-data-disabled:not-data-readonly:not-aria-invalid:data-unchecked:border-box-line-hover hover:not-data-disabled:not-data-readonly:data-unchecked:bg-control-hover hover:not-data-disabled:not-data-readonly:data-checked:bg-primary-hover hover:not-data-disabled:not-data-readonly:data-indeterminate:bg-primary-hover after:absolute after:-inset-x-3 after:-inset-y-2 pointer-coarse:after:-inset-3 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo data-checked:focus-visible:border-transparent data-checked:focus-visible:ring-0 data-checked:focus-visible:outline-2 data-checked:focus-visible:outline-offset-2 data-checked:focus-visible:outline-foreground data-checked:focus-visible:outline-solid data-indeterminate:focus-visible:border-transparent data-indeterminate:focus-visible:ring-0 data-indeterminate:focus-visible:outline-2 data-indeterminate:focus-visible:outline-offset-2 data-indeterminate:focus-visible:outline-foreground data-indeterminate:focus-visible:outline-solid group-has-[:focus-visible]/field-label:not-aria-invalid:focus-visible:border-box-line group-has-[:focus-visible]/field-label:focus-visible:ring-0 group-has-[:focus-visible]/field-label:focus-visible:outline-none data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) aria-invalid:border-danger-line not-aria-invalid:data-indeterminate:border-transparent not-aria-invalid:data-indeterminate:bg-clip-border data-indeterminate:bg-primary data-indeterminate:text-primary-foreground not-aria-invalid:data-checked:border-transparent not-aria-invalid:data-checked:bg-clip-border data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:not-aria-invalid:data-checked:border-transparent group-has-[:focus-visible]/field-label:not-aria-invalid:data-indeterminate:border-transparent",
        className
      )}
      {...props}
      aria-labelledby={ariaLabelledBy}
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
