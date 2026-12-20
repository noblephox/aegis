import type * as React from "react"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"
import { cn } from "cn"

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: SliderPrimitive.Root.Props) {
  // One thumb per value. A scalar value is one thumb; only a slider with no
  // value at all falls back to a [min, max] range.
  const given = value ?? defaultValue
  const _values = Array.isArray(given)
    ? given
    : given === undefined
      ? [min, max]
      : [given]

  return (
    <SliderPrimitive.Root
      className={cn("data-horizontal:w-full data-vertical:h-full", className)}
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control className="relative flex w-full touch-none items-center select-none data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative grow overflow-hidden rounded-full bg-track select-none data-horizontal:h-1.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-1.5"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="bg-primary select-none not-data-dragging:transition-[inset-inline-start,bottom,width,height] not-data-dragging:duration-150 not-data-dragging:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-horizontal:h-full data-vertical:w-full in-aria-invalid:bg-danger data-invalid:bg-danger"
          />
        </SliderPrimitive.Track>
        {/* Local edit: focus lands on the thumb's hidden <input>, so the ring
            is has-[:focus-visible], not the thumb's own focus-visible. */}
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            // A white disc whose accent rim matches the filled range, plus documented drag-handle :active exception (docs/COLOR.md).
            className="relative block size-4 shrink-0 not-data-disabled:not-data-readonly:cursor-grab rounded-full border-2 border-primary-edge bg-card shadow-control outline-hidden transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] select-none not-data-dragging:transition-[inset-inline-start,bottom,box-shadow,border-color] motion-reduce:transition-none after:absolute after:-inset-2 pointer-coarse:after:-inset-3 not-data-disabled:not-data-readonly:hover:ring-4 not-data-disabled:not-data-readonly:hover:ring-halo focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring not-data-disabled:not-data-readonly:active:cursor-grabbing not-data-disabled:not-data-readonly:active:ring-4 not-data-disabled:not-data-readonly:active:ring-halo data-readonly:cursor-default data-disabled:pointer-events-none in-aria-invalid:border-danger-line data-invalid:border-danger-line in-aria-invalid:not-data-disabled:not-data-readonly:hover:ring-danger-ring data-invalid:not-data-disabled:not-data-readonly:hover:ring-danger-ring in-aria-invalid:not-data-disabled:not-data-readonly:active:ring-danger-ring data-invalid:not-data-disabled:not-data-readonly:active:ring-danger-ring in-aria-invalid:focus-visible:ring-danger data-invalid:focus-visible:ring-danger in-aria-invalid:has-[:focus-visible]:ring-danger data-invalid:has-[:focus-visible]:ring-danger"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

function SliderValue({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="slider-value"
      className={cn(
        "shrink-0 text-sm text-muted-foreground tabular-nums max-sm:text-base pointer-coarse:text-base",
        className
      )}
      {...props}
    />
  )
}

export { Slider, SliderValue }
