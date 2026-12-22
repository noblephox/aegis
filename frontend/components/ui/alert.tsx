import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const alertVariants = cva(
  "group/alert relative grid w-full grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-xl border border-card-edge px-(--surface-pad) py-3 text-left text-sm has-data-[slot=alert-action]:grid-cols-[minmax(0,1fr)_auto] has-[>svg]:grid-cols-[auto_minmax(0,1fr)] has-[>svg]:has-data-[slot=alert-action]:grid-cols-[auto_minmax(0,1fr)_auto] has-data-[slot=alert-description]:*:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "border-0 bg-card text-card-foreground ring-1 ring-card-edge shadow-surface",
        ok: "border-ok-edge bg-ok-bg text-ok-fg *:data-[slot=alert-description]:text-foreground *:data-[slot=alert-action]:text-foreground *:[svg]:text-current",
        warn: "border-warn-edge bg-warn-bg text-warn-fg *:data-[slot=alert-description]:text-foreground *:data-[slot=alert-action]:text-foreground *:[svg]:text-current",
        info: "border-info-edge bg-info-bg text-info-fg *:data-[slot=alert-description]:text-foreground *:data-[slot=alert-action]:text-foreground *:[svg]:text-current",
        destructive:
          "border-danger-edge bg-danger-bg text-danger-fg *:data-[slot=alert-description]:text-foreground *:data-[slot=alert-action]:text-foreground *:[svg]:text-current",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      data-variant={variant ?? "default"}
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-heading font-medium group-has-[>svg]/alert:col-start-2",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-1 text-sm leading-5 text-pretty text-muted-foreground group-has-[>svg]/alert:col-start-2 [&_p:not(:last-child)]:mb-4",
        className
      )}
      {...props}
    />
  )
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn(
        "col-start-2 row-start-1 self-center justify-self-end group-has-data-[slot=alert-description]/alert:row-span-2 group-has-[>svg]/alert:col-start-3",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
