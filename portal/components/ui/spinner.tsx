import { cn } from "cn"
import { Loader2Icon } from "lucide-react"

function Spinner({
  className,
  "aria-hidden": ariaHidden,
  ...props
}: React.ComponentProps<"svg">) {
  const hidden = ariaHidden === true || ariaHidden === "true"
  return (
    <Loader2Icon
      data-slot="spinner"
      size={16}
      role={hidden ? undefined : "status"}
      aria-label={hidden ? undefined : "Loading..."}
      aria-hidden={ariaHidden}
      className={cn("animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
