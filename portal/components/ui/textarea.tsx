import * as React from "react"
import { cn } from "cn"

function Textarea({
  className,
  rows,
  style,
  ...props
}: React.ComponentProps<"textarea">) {
  const hasRows = typeof rows === "number" && rows > 0
  return (
    <textarea
      data-slot="textarea"
      rows={rows}
      style={
        hasRows
          ? ({ "--textarea-rows": rows, ...style } as React.CSSProperties)
          : style
      }
      className={cn(
        "flex field-sizing-content max-h-72 w-full overflow-y-auto rounded-lg border border-input bg-control bg-clip-padding px-2.5 py-2 text-sm leading-5 shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none hover:not-disabled:not-read-only:not-aria-invalid:not-focus-visible:border-control-set-line placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) read-only:bg-control-readonly aria-invalid:border-danger-line read-only:enabled:not-focus-visible:not-aria-invalid:border-border",
        hasRows
          ? "min-h-[calc(var(--textarea-rows)*1.25rem+1.125rem)] max-sm:min-h-[calc(var(--textarea-rows)*1.5rem+1.125rem)] pointer-coarse:min-h-[calc(var(--textarea-rows)*1.5rem+1.125rem)]"
          : "min-h-20",
        // Local edit: 16px text on phones and touch everywhere to prevent iOS Safari zoom.
        "max-sm:text-base max-sm:leading-6 pointer-coarse:text-base pointer-coarse:leading-6",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
