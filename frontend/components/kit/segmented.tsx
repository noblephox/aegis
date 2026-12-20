"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"

import {
  SEGMENTED_IDLE,
  SEGMENTED_ITEM,
  SEGMENTED_PILL,
  SEGMENTED_SELECTED,
  SEGMENTED_TRACK,
} from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect

/**
 * The segmented track: a muted rail with the selected item filled (flat).
 * The track is `h-8` (the height of an input or select next to it), items
 * `h-7`. It is as wide as its choices, in a form field too, and scrolls
 * sideways on its own when they can't fit (no scrollbar drawn, the edge with
 * more behind it fades); focus rings are inset so the scroller never clips them.
 * Shared by Tabs-like view switches (time range, mode), so a panel never
 * ends up with two kinds of tab bar. Section navigation lives in the sidebar.
 *
 * `isolate` keeps the sliding fill’s z-index from competing with the sticky
 * header’s.
 */
export {
  SEGMENTED_IDLE,
  SEGMENTED_ITEM,
  SEGMENTED_SELECTED,
  SEGMENTED_TRACK,
}

/**
 * A static switch between views of the same data (not navigation). A radio
 * group with a roving tabindex: one Tab stop (the selected item), ←/→ (and
 * ↑/↓) move and select, Home/End jump to the ends. Name it with `label`, or
 * with `labelledBy` when a visible title sits next to it.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  labelledBy,
  className,
}: {
  value: T
  onChange: (value: T) => void
  options: { value: T; label: React.ReactNode; disabled?: boolean }[]
  label: string
  /** Id of a visible title; wins over `label` for the accessible name. */
  labelledBy?: string
  className?: string
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [pill, setPill] = useState<{
    left: number
    top: number
    width: number
    height: number
    animate: boolean
  } | null>(null)
  const prevValue = useRef<T>(value)
  const optionKey = options.map((o) => o.value).join("\0")

  const measureRef = useRef((shouldAnimate: boolean) => {
    const track = trackRef.current
    if (!track) return
    const active = track.querySelector<HTMLElement>(
      '[role="radio"][aria-checked="true"]'
    )
    if (!active) {
      setPill(null)
      return
    }
    // Sub-pixel box of the active item in the track's scroll coordinates.
    // offsetLeft/offsetWidth round to whole pixels: with text-sized items the
    // pill then misses the item by up to a pixel, and can poke past the
    // track's end padding, which makes the track scroll (and fade its end).
    // Divide by the track's scale so a zooming popover doesn't skew it
    // (offsetHeight is rounded too, so ignore sub-percent differences).
    const t = track.getBoundingClientRect()
    const a = active.getBoundingClientRect()
    const scale = track.offsetHeight ? t.height / track.offsetHeight : 1
    const k = scale > 0 && Math.abs(scale - 1) > 0.01 ? 1 / scale : 1
    const left = (a.left - t.left) * k - track.clientLeft + track.scrollLeft
    const top = (a.top - t.top) * k - track.clientTop + track.scrollTop
    const width = a.width * k
    const height = a.height * k
    setPill((prev) => {
      if (
        prev &&
        Math.abs(prev.left - left) < 0.05 &&
        Math.abs(prev.top - top) < 0.05 &&
        Math.abs(prev.width - width) < 0.05 &&
        Math.abs(prev.height - height) < 0.05
      ) {
        return prev
      }
      return {
        left,
        top,
        width,
        height,
        animate: shouldAnimate && prev !== null,
      }
    })
  })

  useIsomorphicLayoutEffect(() => {
    const valueChanged = prevValue.current !== value
    prevValue.current = value
    measureRef.current(valueChanged)
  }, [value, optionKey])

  useIsomorphicLayoutEffect(() => {
    const track = trackRef.current
    if (!track || typeof ResizeObserver === "undefined") return
    const sync = () => measureRef.current(false)
    const observer = new ResizeObserver(sync)
    const observeAll = () => {
      observer.disconnect()
      observer.observe(track)
      for (const btn of Array.from(
        track.querySelectorAll<HTMLElement>('[role="radio"]')
      )) {
        observer.observe(btn)
      }
    }
    observeAll()
    const mutations =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            observeAll()
            sync()
          })
    mutations?.observe(track, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return () => {
      observer.disconnect()
      mutations?.disconnect()
    }
  }, [])

  const enabled = options.filter((o) => !o.disabled)
  const focusable = options.some((o) => o.value === value && !o.disabled)
    ? value
    : enabled[0]?.value

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0
    const at = enabled.findIndex((o) => o.value === value)
    let next: (typeof options)[number] | undefined
    if (step) {
      next =
        at === -1
          ? enabled[step > 0 ? 0 : enabled.length - 1]
          : enabled[(at + step + enabled.length) % enabled.length]
    } else if (event.key === "Home") next = enabled[0]
    else if (event.key === "End") next = enabled[enabled.length - 1]
    if (!next) return
    event.preventDefault()
    if (next.value !== value) onChange(next.value)
    const track = event.currentTarget
    requestAnimationFrame(() => {
      const target = track.querySelector<HTMLElement>(
        `[data-value="${CSS.escape(next.value)}"]`
      )
      if (!target) return
      target.focus()
      target.scrollIntoView?.({ inline: "nearest", block: "nearest" })
    })
  }

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      data-slot="segmented"
      onKeyDown={onKeyDown}
      // `w-fit!`: a form Field stretches its children; the track is as wide as
      // its choices, with no empty end.
      className={cn(
        "relative",
        SEGMENTED_TRACK,
        "w-fit!",
        className
      )}
    >
      {pill ? (
        <span
          aria-hidden
          data-slot="segmented-indicator"
          style={{
            transform: `translate3d(${pill.left}px, ${pill.top}px, 0)`,
            width: `${pill.width}px`,
            height: `${pill.height}px`,
          }}
          className={cn(
            SEGMENTED_PILL,
            "pointer-events-none absolute top-0 left-0 z-0",
            pill.animate &&
              "transition-[transform,width,height] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
          )}
        />
      ) : null}
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-value={option.value}
            disabled={option.disabled}
            tabIndex={option.value === focusable ? 0 : -1}
            onClick={(event) => {
              onChange(option.value)
              event.currentTarget.scrollIntoView?.({
                inline: "nearest",
                block: "nearest",
              })
            }}
            className={cn(
              SEGMENTED_ITEM,
              "z-10 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5",
              selected
                ? pill
                  ? "text-foreground"
                  : SEGMENTED_SELECTED
                : SEGMENTED_IDLE
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
