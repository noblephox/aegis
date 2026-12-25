import type * as React from "react"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"
import { cn } from "cn"

/** Base UI passes no aria-invalid to the range input, the part that takes focus. */
function markInvalid(input: HTMLInputElement | null) {
  input?.setAttribute("aria-invalid", "true")
  return () => input?.removeAttribute("aria-invalid")
}

/**
 * Local edit: where a value stands on the track, as plain CSS. Base UI measures
 * it in the browser, so the server drew an empty track without a thumb and the
 * range filled up on every opening. Half a thumb (`size-4`) is kept at both ends.
 */
type Place = Pick<SliderPrimitive.Root.State, "min" | "max" | "orientation">
const share = (value: number, { min, max }: Place) =>
  max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0
const at = (value: number, place: Place) =>
  `calc(0.5rem + (100% - 1rem) * ${share(value, place)})`

function thumbStyle(index: number) {
  return (state: SliderPrimitive.Root.State): React.CSSProperties => ({
    [state.orientation === "vertical" ? "bottom" : "insetInlineStart"]: at(
      state.values[index],
      state
    ),
    visibility: undefined,
  })
}

function rangeStyle(state: SliderPrimitive.Root.State): React.CSSProperties {
  const vertical = state.orientation === "vertical"
  const first = state.values[0]
  const last = state.values[state.values.length - 1]
  const isRange = state.values.length > 1
  return {
    [vertical ? "bottom" : "insetInlineStart"]: isRange ? at(first, state) : 0,
    [vertical ? "height" : "width"]: isRange
      ? `calc((100% - 1rem) * ${share(last, state) - share(first, state)})`
      : at(first, state),
    visibility: undefined,
  }
}

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  "aria-invalid": ariaInvalid,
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
      thumbAlignment="edge-client-only"
      {...props}
    >
      <SliderPrimitive.Control className="group/slider relative flex w-full touch-none items-center select-none data-disabled:cursor-not-allowed data-disabled:opacity-(--disabled-opacity) data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative grow overflow-hidden rounded-full bg-track select-none data-horizontal:h-1.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-1.5"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            style={rangeStyle}
            className="bg-primary select-none not-data-dragging:transition-[inset-inline-start,bottom,width,height] not-data-dragging:duration-150 not-data-dragging:ease-out group-has-aria-invalid/slider:bg-danger data-invalid:bg-danger motion-reduce:transition-none data-horizontal:h-full data-vertical:w-full"
          />
        </SliderPrimitive.Track>
        {/* Local edit: focus lands on the thumb's hidden <input>, so the ring
            is has-[:focus-visible], not the thumb's own focus-visible. */}
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            style={thumbStyle(index)}
            inputRef={
              ariaInvalid && ariaInvalid !== "false" ? markInvalid : undefined
            }
            // A white disc whose accent rim matches the filled range, plus documented drag-handle :active exception (docs/COLOR.md).
            // Insets count from inside the 2px border: 12 + 2 * 14 = a 40px touch area.
            className="relative block size-4 shrink-0 rounded-full border-2 border-primary-edge bg-card shadow-control outline-hidden transition-[color,background-color,border-color,box-shadow] duration-150 ease-out select-none not-data-dragging:transition-[inset-inline-start,bottom,box-shadow,border-color] not-data-disabled:not-data-readonly:cursor-grab after:absolute after:-inset-2 not-data-disabled:not-data-readonly:hover:ring-4 not-data-disabled:not-data-readonly:hover:ring-halo focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden not-data-disabled:not-data-readonly:active:cursor-grabbing not-data-disabled:not-data-readonly:active:ring-4 not-data-disabled:not-data-readonly:active:ring-halo has-aria-invalid:border-danger-line has-aria-invalid:not-data-disabled:not-data-readonly:hover:ring-danger-ring has-aria-invalid:focus-visible:ring-danger has-aria-invalid:not-data-disabled:not-data-readonly:active:ring-danger-ring has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-aria-invalid:has-[:focus-visible]:ring-danger data-invalid:border-danger-line data-invalid:not-data-disabled:not-data-readonly:hover:ring-danger-ring data-invalid:focus-visible:ring-danger data-invalid:not-data-disabled:not-data-readonly:active:ring-danger-ring data-invalid:has-[:focus-visible]:ring-danger data-readonly:cursor-default motion-reduce:transition-none pointer-coarse:after:-inset-3.5 data-disabled:pointer-events-none"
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
