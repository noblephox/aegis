import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content max-h-72 min-h-16 w-full overflow-y-auto rounded-lg border border-input bg-control px-2.5 py-2 text-sm transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-50 read-only:bg-control-readonly aria-invalid:border-danger-line read-only:enabled:border-border",
        // Local edit: 16px text in a Field on phones and touch, like the Input's.
        "in-data-[slot=field]:max-sm:text-base in-data-[slot=field]:pointer-coarse:text-base",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
