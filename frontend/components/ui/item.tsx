"use client"

import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const ItemGroupContext = React.createContext(false)

function ItemGroup({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <ItemGroupContext.Provider value={true}>
      <div
        role="list"
        data-slot="item-group"
        // Row sizes set the default gap through a variable, so a caller's gap-* always wins.
        className={cn(
          "group/item-group flex w-full flex-col gap-(--item-gap) [--item-gap:1rem] has-data-[size=sm]:[--item-gap:0.625rem] has-data-[size=xs]:[--item-gap:0.5rem]",
          className
        )}
        {...props}
      >
        {children}
      </div>
    </ItemGroupContext.Provider>
  )
}

function ItemSeparator({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-separator"
      // Local edit: plain decorative divider (no aria-orientation) so ItemGroup role="list" stays ARIA-valid.
      role="none"
      className={cn("my-2 h-px w-full shrink-0 bg-(--divider)", className)}
      {...props}
    />
  )
}

const itemVariants = cva(
  "group/item flex w-full flex-wrap items-center rounded-lg border text-sm transition-colors duration-150 outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) [a]:transition-colors [a]:not-aria-disabled:not-data-disabled:cursor-pointer [button]:transition-colors [button]:not-disabled:not-aria-disabled:not-data-disabled:cursor-pointer",
  {
    variants: {
      variant: {
        default:
          "border-transparent [a]:not-aria-disabled:not-data-disabled:hover:bg-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-hover",
        outline:
          "border-border bg-control bg-clip-border [a]:not-aria-disabled:not-data-disabled:hover:bg-control-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-control-hover",
        muted:
          "border-transparent bg-subtle [a]:not-aria-disabled:not-data-disabled:hover:bg-secondary-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-secondary-hover",
        row: "rounded-none border-0 duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [a]:not-aria-disabled:not-data-disabled:hover:bg-table-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-table-hover",
      },
      size: {
        default: "gap-2.5 px-3 py-2.5",
        // Local edit: distinct compact sm spacing vs default.
        sm: "gap-2 px-3 py-2",
        xs: "gap-2 px-2.5 py-2 in-data-[slot=dropdown-menu-content]:p-0 in-data-[slot=menu-content]:p-0",
      },
    },
    compoundVariants: [
      {
        variant: "row",
        size: "default",
        className: "px-(--surface-pad) py-3",
      },
      {
        variant: "row",
        size: "sm",
        className: "px-(--surface-pad) py-2.5",
      },
      {
        variant: "row",
        size: "xs",
        className: "px-(--surface-pad) py-2",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Item({
  className,
  variant = "default",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"div"> & VariantProps<typeof itemVariants>) {
  const inGroup = React.useContext(ItemGroupContext)
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        ...(inGroup ? { role: "listitem" } : undefined),
        className: cn(itemVariants({ variant, size, className })),
      },
      props
    ),
    render,
    state: {
      slot: "item",
      variant,
      size,
    },
  })
}

const itemMediaVariants = cva(
  // Local edit: only offset 16px icons by 2px so Avatars and images sit flush with title cap line.
  "flex shrink-0 items-center justify-center gap-2 group-has-data-[slot=item-description]/item:self-start [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "group-has-data-[slot=item-description]/item:translate-y-0.5 [&_svg:not([class*='size-'])]:size-4",
        image:
          "size-10 overflow-hidden rounded-sm group-data-[size=sm]/item:size-8 group-data-[size=xs]/item:size-6 [&_img]:size-full [&_img]:object-cover",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function ItemMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      className={cn(itemMediaVariants({ variant, className }))}
      {...props}
    />
  )
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1 group-data-[size=sm]/item:gap-0.5 group-data-[size=xs]/item:gap-0 [&+[data-slot=item-content]]:flex-none",
        className
      )}
      {...props}
    />
  )
}

function ItemTitle({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn(
        "flex min-w-0 items-center gap-2 text-sm leading-5 font-medium underline-offset-4",
        className
      )}
      {...props}
    >
      {typeof children === "string" || typeof children === "number" ? (
        <span className="min-w-0 truncate">{children}</span>
      ) : (
        children
      )}
    </div>
  )
}

function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      // Local edit: no underlined link text (docs/DESIGN_GUIDELINES.md §3).
      className={cn(
        "line-clamp-2 text-left text-sm leading-5 font-normal text-pretty text-muted-foreground group-data-[size=sm]/item:text-xs group-data-[size=sm]/item:leading-4 group-data-[size=xs]/item:text-xs group-data-[size=xs]/item:leading-4",
        className
      )}
      {...props}
    />
  )
}

function ItemActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("flex items-center gap-2", className)}
      {...props}
    />
  )
}

function ItemHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-header"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className
      )}
      {...props}
    />
  )
}

function ItemFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-footer"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className
      )}
      {...props}
    />
  )
}

export {
  Item,
  ItemMedia,
  ItemContent,
  ItemActions,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
  ItemDescription,
  ItemHeader,
  ItemFooter,
}
