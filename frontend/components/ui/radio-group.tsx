"use client"

import { useState } from "react"
import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cn } from "cn"

import { useFieldLabelId } from "@/components/ui/field"
import { readEarlyRadios, useEarlyPress } from "@/hooks/use-early-press"

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  useState(readEarlyRadios)
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid w-full gap-2", className)}
      {...props}
    />
  )
}

function RadioGroupItem({
  className,
  inputRef,
  ...props
}: RadioPrimitive.Root.Props) {
  const ariaLabelledBy = useFieldLabelId(
    props.id,
    props["aria-label"],
    props["aria-labelledby"]
  )
  const earlyPressRef = useEarlyPress(inputRef)
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "bg-control bg-clip-border group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-box-line transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none hover:not-data-disabled:not-data-readonly:not-aria-invalid:not-data-checked:border-box-line-hover hover:not-data-disabled:not-data-readonly:not-data-checked:bg-control-hover hover:not-data-disabled:not-data-readonly:data-checked:bg-primary-hover after:absolute after:-inset-x-3 after:-inset-y-2 pointer-coarse:after:-inset-3 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo data-checked:focus-visible:border-transparent data-checked:focus-visible:ring-0 data-checked:focus-visible:outline-2 data-checked:focus-visible:outline-offset-2 data-checked:focus-visible:outline-foreground data-checked:focus-visible:outline-solid group-has-[:focus-visible]/field-label:not-aria-invalid:focus-visible:border-box-line group-has-[:focus-visible]/field-label:focus-visible:ring-0 group-has-[:focus-visible]/field-label:focus-visible:outline-none data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) aria-invalid:border-danger-line not-aria-invalid:data-checked:border-transparent data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:not-aria-invalid:data-checked:border-transparent",
        className
      )}
      {...props}
      inputRef={earlyPressRef}
      aria-labelledby={ariaLabelledBy}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        keepMounted
        className="pointer-events-none flex size-full items-center justify-center transition-[scale,opacity] duration-150 ease-out data-ending-style:scale-50 data-ending-style:opacity-0 data-starting-style:scale-50 data-starting-style:opacity-0 data-unchecked:scale-50 data-unchecked:opacity-0"
      >
        <span className="size-2 rounded-full bg-primary-knob" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  )
}

export { RadioGroup, RadioGroupItem }
