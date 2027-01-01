"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { TOUCH_FIELD } from "@/lib/touch-field"

function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        "group/input-group relative flex h-8 w-full min-w-0 items-center rounded-lg border border-input bg-control bg-clip-border shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 hover:not-has-[[data-slot=input-group-control]:disabled]:not-has-[[data-slot=input-group-control]:read-only]:not-has-[[data-slot][aria-invalid=true]]:not-focus-within:border-control-set-line has-[[data-slot=input-group-control]:disabled]:cursor-not-allowed has-[[data-slot=input-group-control]:disabled]:opacity-(--disabled-opacity) has-[[data-slot=input-group-control]:disabled]:**:disabled:opacity-100 has-[[data-slot=input-group-control]:disabled]:**:aria-disabled:opacity-100 has-[[data-slot=input-group-control]:read-only]:bg-control-readonly not-aria-invalid:not-has-[[data-slot][aria-invalid=true]]:has-[[data-slot=input-group-control]:read-only:not(:focus-visible,:disabled)]:border-transparent has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-3 has-[[data-slot=input-group-control]:focus-visible]:ring-halo has-[[data-slot][aria-invalid=true]]:border-danger-line has-[>[data-align=block-end]]:h-auto! has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto! has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto! has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5",
        TOUCH_FIELD,
        className
      )}
      {...props}
    />
  )
}

// Touch: buttons side by side stand 16px apart, so their 40px hit areas
// (`touch-hit`) meet without overlapping; the buttons keep their size.
// A 24px button at an end has the same room at its side as above it: 4px,
// 1px of it the field's edge.
const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 pointer-coarse:has-[>button~button]:gap-4 text-sm font-medium text-muted-foreground select-none in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base [&>kbd]:rounded-[max(0px,calc(var(--radius)-5px))] [&>svg]:shrink-0 [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start":
          "order-first py-0 pl-2 has-[>button]:pl-[3px] has-[>kbd]:pl-1.5",
        "inline-end":
          "order-last py-0 pr-2 has-[>button]:pr-[3px] has-[>kbd]:pr-1.5",
        "block-start":
          "order-first w-full justify-start px-2.5 py-2",
        "block-end":
          "order-last w-full justify-start px-2.5 py-2",
      },
    },
    defaultVariants: {
      align: "inline-start",
    },
  }
)

function InputGroupAddon({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) {
          return
        }
        e.currentTarget.parentElement
          ?.querySelector<HTMLElement>(
            '[data-slot="input-group-control"],input,textarea'
          )
          ?.focus()
      }}
      {...props}
    />
  )
}

const inputGroupButtonVariants = cva("flex items-center shadow-none", {
  variants: {
    size: {
      xs: "h-6 gap-1 rounded-sm px-1.5 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5 [&>svg:not([class*='size-'])]:size-3",
      sm: "h-7 gap-1 px-2.5 text-sm",
      "icon-xs":
        "size-6 rounded-sm p-0 has-[>svg]:p-0",
      "icon-sm": "size-7 p-0 has-[>svg]:p-0",
    },
  },
  defaultVariants: {
    size: "xs",
  },
})

function InputGroupButton({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "type"> &
  VariantProps<typeof inputGroupButtonVariants> & {
    type?: "button" | "submit" | "reset"
  }) {
  const buttonSize = size ?? "xs"
  return (
    <Button
      type={type}
      data-slot="input-group-button"
      size={buttonSize}
      data-size={buttonSize}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size: buttonSize }), className)}
      {...props}
    />
  )
}

function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

function InputGroupInput({
  className,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn(
        "h-full flex-1 rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent read-only:bg-transparent aria-invalid:ring-0 in-data-[slot=field]:max-sm:h-full in-data-[slot=field]:pointer-coarse:h-full",
        className
      )}
      {...props}
    />
  )
}

function InputGroupTextarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn(
        "flex-1 resize-none rounded-none border-0 bg-transparent py-2 shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent read-only:bg-transparent aria-invalid:ring-0",
        className
      )}
      {...props}
    />
  )
}

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupInput,
  InputGroupTextarea,
}
