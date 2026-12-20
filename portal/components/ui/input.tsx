import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"

import { TOUCH_FIELD } from "@/lib/touch-field"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-control bg-clip-padding px-2.5 py-1 text-sm text-ellipsis shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none file:mr-2 file:inline-flex file:h-5.5 file:cursor-pointer file:items-center file:rounded-md file:border file:border-border file:bg-secondary file:px-2 file:text-xs file:font-medium file:text-foreground not-disabled:hover:file:bg-secondary-hover disabled:file:cursor-not-allowed hover:not-disabled:not-read-only:not-aria-invalid:not-focus-visible:border-control-set-line placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) read-only:bg-control-readonly aria-invalid:border-danger-line read-only:enabled:not-focus-visible:not-aria-invalid:border-border max-sm:text-base pointer-coarse:text-base in-data-[slot=field]:max-sm:file:h-7 in-data-[slot=field]:max-sm:file:text-sm in-data-[slot=field]:pointer-coarse:file:h-7 in-data-[slot=field]:pointer-coarse:file:text-sm",
        TOUCH_FIELD, // Local edit: 40px height in a Field on touch; 16px text everywhere to prevent iOS zoom.
        className
      )}
      {...props}
    />
  )
}

export { Input }
