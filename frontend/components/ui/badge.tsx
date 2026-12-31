import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const badgeVariants = cva(
  "group/badge inline-flex h-(--pill-h) w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-(--pill-px) text-(length:--pill-text) leading-(--pill-leading) font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-halo has-data-[icon=inline-end]:pe-[calc(var(--pill-px)-0.125rem)] has-data-[icon=inline-start]:ps-[calc(var(--pill-px)-0.125rem)] has-[>svg:first-child:not(:last-child)]:ps-[calc(var(--pill-px)-0.125rem)] has-[>svg:last-child:not(:first-child)]:pe-[calc(var(--pill-px)-0.125rem)] aria-invalid:border-danger-line disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) [a]:not-aria-disabled:not-data-disabled:cursor-pointer [button]:not-disabled:not-aria-disabled:not-data-disabled:cursor-pointer [&>svg]:pointer-events-none [&>svg]:size-(--pill-icon)!",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a]:not-aria-disabled:not-data-disabled:hover:bg-primary-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-primary-hover focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground focus-visible:outline-solid",
        secondary:
          "border-pill-line bg-pill bg-clip-border text-foreground [a]:not-aria-disabled:not-data-disabled:hover:bg-hover [a]:not-aria-disabled:not-data-disabled:hover:text-foreground [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:text-foreground",
        destructive:
          "border-danger-pill-line bg-danger-pill bg-clip-border text-danger-fg focus-visible:border-danger-line focus-visible:ring-danger-ring [a]:not-aria-disabled:not-data-disabled:hover:bg-danger-bg-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-danger-bg-hover",
        outline:
          "border-input bg-transparent text-foreground [a]:not-aria-disabled:not-data-disabled:hover:bg-hover [a]:not-aria-disabled:not-data-disabled:hover:text-foreground [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:text-foreground",
        ghost:
          "text-muted-foreground [a]:not-aria-disabled:not-data-disabled:hover:bg-hover [a]:not-aria-disabled:not-data-disabled:hover:text-foreground [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:bg-hover [button]:not-disabled:not-aria-disabled:not-data-disabled:hover:text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  size,
  render,
  ...props
}: useRender.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    size?: "compact" | "regular"
  }) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
      "badge-size": size,
    },
  })
}

export { Badge, badgeVariants }
