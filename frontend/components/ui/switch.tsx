"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

import { useFieldLabelId } from "@/components/ui/field"
import { useEarlyPress } from "@/hooks/use-early-press"

// The ::after is the hit area: 8px either side, 6px over and under; on a
// touch screen 40px tall (same look).
function Switch({
  className,
  size = "default",
  inputRef,
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default"
}) {
  const ariaLabelledBy = useFieldLabelId(
    props.id,
    props["aria-label"],
    props["aria-labelledby"]
  )
  const earlyPressRef = useEarlyPress(inputRef)
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "aria-invalid:ring-1 aria-invalid:ring-danger-line peer group/switch relative inline-flex shrink-0 items-center align-middle rounded-full border-0 p-0.5 transition-[color,background-color,box-shadow] duration-150 ease-out outline-none after:absolute after:-inset-x-2 after:-inset-y-1.5 pointer-coarse:after:inset-y-[calc(50%-20px)] focus-visible:ring-3 focus-visible:ring-halo data-checked:focus-visible:ring-0 data-checked:focus-visible:outline-2 data-checked:focus-visible:outline-offset-2 data-checked:focus-visible:outline-foreground data-checked:focus-visible:outline-solid group-has-[:focus-visible]/field-label:focus-visible:ring-0 group-has-[:focus-visible]/field-label:focus-visible:outline-none data-[size=default]:h-5 data-[size=default]:w-9 data-[size=sm]:h-4 data-[size=sm]:w-7 data-checked:bg-primary hover:not-data-disabled:not-data-readonly:data-checked:bg-primary-hover data-unchecked:bg-switch-track hover:not-data-disabled:not-data-readonly:data-unchecked:bg-switch-track-hover data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity)",
        className
      )}
      {...props}
      inputRef={earlyPressRef}
      aria-labelledby={ariaLabelledBy}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-switch-thumb ring-0 transition-[translate,background-color] duration-150 ease-out group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-4 group-data-[size=sm]/switch:data-checked:translate-x-3 data-checked:bg-primary-knob group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
