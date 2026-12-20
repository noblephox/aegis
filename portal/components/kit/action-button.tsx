"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useMinimumBusy } from "@/hooks/use-pending-phase"
import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"
import { cn } from "@/lib/utils"

type ButtonProps = React.ComponentProps<typeof Button>

/**
 * Anti-blink action button for click-triggered async mutations
 * (`Re-evaluate`, `Pause`, `Acknowledge`, `Save`, `Retry`, `Probe now`).
 *
 * - The label never changes: busy is the `<Spinner />` in the icon's slot
 *   (cross-faded over 150ms) plus `aria-busy`, so the button keeps its own
 *   natural width and nothing beside it moves. There is no busy label.
 * - Without an `icon`, the spinner stands over the middle of the label while
 *   the label fades out, so the width still holds.
 * - Guarantees at least `minBusyMs` (default 350ms) visible progress whether
 *   driven by `onAction` (atomic settle) or an external `busy` boolean.
 */
export function ActionButton({
  busy: externalBusy = false,
  icon,
  onAction,
  minBusyMs = MIN_ACTION_MS,
  disabled,
  onClick,
  children,
  className,
  ...props
}: Omit<ButtonProps, "children"> & {
  /** External busy flag; latched to at least `minBusyMs` so fast responses never blink. */
  busy?: boolean
  /** Resting leading icon; cross-fades with `<Spinner />` when busy. */
  icon?: React.ReactNode
  /** Async handler wrapped in `withMinDuration(..., minBusyMs)` with double-click guard. */
  onAction?: () => Promise<unknown> | unknown
  /** Minimum busy duration in ms (default 350). */
  minBusyMs?: number
  children: React.ReactNode
}) {
  const [internalBusy, setInternalBusy] = React.useState(false)
  const lockRef = React.useRef(false)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const latchedExternal = useMinimumBusy(externalBusy, minBusyMs)
  const isBusy = internalBusy || latchedExternal

  const handleClick: ButtonProps["onClick"] = (event) => {
    onClick?.(event)
    if (event.defaultPrevented || !onAction) return
    if (lockRef.current || isBusy || disabled) return
    lockRef.current = true
    setInternalBusy(true)
    void withMinDuration(() => onAction(), minBusyMs).finally(() => {
      lockRef.current = false
      if (mountedRef.current) setInternalBusy(false)
    })
  }

  const iconSize =
    props.size === "xs" || props.size === "icon-xs"
      ? "size-3"
      : props.size === "sm" || props.size === "icon-sm"
        ? "size-3.5"
        : "size-4"
  const svgSize =
    props.size === "xs" || props.size === "icon-xs"
      ? "[&>svg]:size-3"
      : props.size === "sm" || props.size === "icon-sm"
        ? "[&>svg]:size-3.5"
        : "[&>svg]:size-4"

  return (
    <Button
      {...props}
      disabled={Boolean(disabled || isBusy)}
      focusableWhenDisabled
      aria-busy={isBusy || undefined}
      onClick={handleClick}
      className={cn(className)}
    >
      {icon ? (
        <span
          data-icon="inline-start"
          aria-hidden="true"
          className={cn("inline-grid shrink-0 place-items-center", iconSize)}
        >
          <span
            className={cn(
              "col-start-1 row-start-1 inline-flex items-center justify-center transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              svgSize,
              isBusy ? "opacity-0" : "opacity-100"
            )}
          >
            {icon}
          </span>
          <Spinner
            aria-hidden="true"
            role={undefined}
            aria-label={undefined}
            className={cn(
              "col-start-1 row-start-1 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              iconSize,
              isBusy ? "opacity-100" : "opacity-0",
              !isBusy && "animate-none"
            )}
          />
        </span>
      ) : null}

      {icon ? (
        children
      ) : (
        // No icon slot: the spinner stands over the label, which keeps its
        // width (and its accessible name) while it fades.
        <span className="inline-grid place-items-center">
          <span
            className={cn(
              "col-start-1 row-start-1 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              isBusy ? "opacity-0" : "opacity-100"
            )}
          >
            {children}
          </span>
          <Spinner
            aria-hidden="true"
            role={undefined}
            aria-label={undefined}
            className={cn(
              "col-start-1 row-start-1 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
              iconSize,
              isBusy ? "opacity-100" : "opacity-0",
              !isBusy && "animate-none"
            )}
          />
        </span>
      )}
    </Button>
  )
}
