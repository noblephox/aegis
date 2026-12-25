"use client"

import * as React from "react"
import { Toggle as TogglePrimitive } from "@base-ui/react/toggle"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { labelContent } from "@/lib/label-content"

const toggleVariants = cva(
  // Local edit: touch-hit 40px coarse-pointer area, cursor parity with Button, color/border/ring transitions, distinct light/dark active fill vs hover, drop Radix data-[state=on], dark outline parity with Button.
  "group/toggle touch-hit relative inline-flex cursor-pointer items-center justify-center rounded-lg border border-transparent bg-clip-border text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none not-disabled:not-aria-disabled:hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-invalid:border-danger-line not-disabled:not-aria-disabled:aria-pressed:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-transparent not-disabled:not-aria-disabled:hover:bg-hover not-disabled:not-aria-disabled:aria-pressed:bg-selected not-disabled:not-aria-disabled:aria-pressed:hover:bg-selected",
        outline:
          "border border-input bg-control shadow-control not-disabled:not-aria-disabled:aria-pressed:not-focus-visible:border-control-set-line not-disabled:not-aria-disabled:hover:bg-control-hover not-disabled:not-aria-disabled:aria-pressed:bg-control-on not-disabled:not-aria-disabled:aria-pressed:hover:bg-control-on",
      },
      size: {
        default:
          "h-8 min-w-8 gap-1.5 px-2.5 pointer-coarse:not-has-[>svg:only-child]:min-h-10 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 has-[>svg:first-child:not(:last-child)]:pl-2 has-[>svg:last-child:not(:first-child)]:pr-2 has-[>svg:only-child]:px-0",
        sm: "h-7 min-w-7 gap-1 rounded-md px-2.5 text-sm has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5 has-[>svg:only-child]:px-0 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 min-w-9 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2.5 has-[>svg:only-child]:px-0",
      },
    },
    // On touch as Button: 40px with a word or an outline; a bare icon stays 32px.
    compoundVariants: [
      {
        variant: "outline",
        size: "default",
        className: "pointer-coarse:min-h-10 pointer-coarse:min-w-10",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Toggle({
  className,
  children,
  variant = "default",
  size = "default",
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    >
      {labelContent(children)}
    </TogglePrimitive>
  )
}

export { Toggle, toggleVariants }
