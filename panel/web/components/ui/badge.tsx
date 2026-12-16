import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const badgeVariants = cva(
  "group/badge inline-flex h-(--pill-h) w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-(--pill-px) text-(length:--pill-text) leading-(--pill-leading) font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-halo has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-danger-line [&>svg]:pointer-events-none [&>svg]:size-(--pill-icon)!",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a]:hover:bg-primary-hover",
        secondary:
          "bg-label text-label-fg [a]:hover:bg-label-hover [a]:hover:text-foreground",
        destructive:
          "bg-danger-bg text-danger-fg focus-visible:ring-danger-ring [a]:hover:bg-danger-bg-hover",
        outline:
          "bg-label text-label-fg [a]:border-action-line [a]:hover:bg-label-hover [a]:hover:text-foreground",
        ghost:
          "text-muted-foreground hover:bg-hover hover:text-foreground",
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
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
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
    },
  })
}

export { Badge, badgeVariants }
