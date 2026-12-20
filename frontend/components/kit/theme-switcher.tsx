"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { CheckIcon, MoonIcon, SunIcon } from "lucide-react"

import { useColorTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  SEGMENTED_IDLE,
  SEGMENTED_PILL,
  SEGMENTED_SELECTED,
} from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { dismissShellOverlays } from "@/lib/shortcuts"
import { getGrayMeta, getThemeMeta } from "@/lib/themes"
import { cn } from "@/lib/utils"

const ICON = "size-3.5 shrink-0"
/** The mode's icon, the same in the switcher, the toggle and the palette. */
export const MODE_ICON = {
  light: SunIcon,
  dark: MoonIcon,
} as const

const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
// Outside the swatch ring without colliding into neighboring swatches.
const SWATCH_FOCUS =
  "outline-none focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

type PillRect = {
  left: number
  top: number
  width: number
  height: number
  animate: boolean
}

function useSlidingPill(
  trackRef: React.RefObject<HTMLDivElement | null>,
  activeKey: string | null
) {
  const [pill, setPill] = React.useState<PillRect | null>(null)
  const prevKey = React.useRef<string | null>(activeKey)

  const measureRef = React.useRef((shouldAnimate: boolean) => {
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
    if (width === 0 || height === 0) return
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
    const changed = prevKey.current !== activeKey
    prevKey.current = activeKey
    measureRef.current(changed)
  }, [activeKey])

  useIsomorphicLayoutEffect(() => {
    const track = trackRef.current
    if (!track || typeof ResizeObserver === "undefined") return
    const sync = () => measureRef.current(false)
    const observer = new ResizeObserver(sync)
    observer.observe(track)
    return () => observer.disconnect()
  }, [trackRef])

  return pill
}

function useRovingRadioGroup({
  count,
  activeIndex,
  onSelect,
}: {
  count: number
  activeIndex: number
  onSelect: (index: number) => void
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])
  const tabStop = activeIndex >= 0 ? activeIndex : 0

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (count <= 0) return
    const from = refs.current.findIndex((el) => el === document.activeElement)
    if (from < 0) return
    let next: number | null = null
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (from + 1) % count
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (from - 1 + count) % count
    } else if (event.key === "Home") {
      next = 0
    } else if (event.key === "End") {
      next = count - 1
    }
    if (next === null) return
    event.preventDefault()
    onSelect(next)
    refs.current[next]?.focus()
  }

  return { refs, tabStop, onKeyDown }
}

type PillOption<T extends string> = {
  id: T
  label: string
  icon: React.ReactNode
}

/** Segmented radios with a sliding pill (Mode, Contrast). */
function PillRadios<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly PillOption<T>[]
  value: T
  onChange: (next: T) => void
}) {
  const trackRef = React.useRef<HTMLDivElement>(null)
  const pill = useSlidingPill(trackRef, value)
  const activeIndex = options.findIndex((m) => m.id === value)
  const roving = useRovingRadioGroup({
    count: options.length,
    activeIndex,
    onSelect: (index) => {
      const option = options[index]
      if (option) onChange(option.id)
    },
  })

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={label}
      onKeyDown={roving.onKeyDown}
      className={cn(
        "relative isolate grid h-8 w-full items-center gap-0.5 rounded-lg bg-segment-track p-0.5 text-muted-foreground pointer-coarse:h-10",
        options.length === 2 ? "grid-cols-2" : "grid-cols-3"
      )}
    >
      {pill ? (
        <span
          aria-hidden="true"
          data-slot="pill-radio-indicator"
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
      {options.map(({ id, label: text, icon }, index) => {
        const selected = value === id
        return (
          <button
            key={id}
            ref={(el) => {
              roving.refs.current[index] = el
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === roving.tabStop ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              "touch-hit relative z-10 inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium whitespace-nowrap transition-colors duration-100 select-none disabled:cursor-not-allowed aria-disabled:cursor-not-allowed pointer-coarse:h-9",
              FOCUS,
              selected
                ? pill
                  ? "text-foreground"
                  : SEGMENTED_SELECTED
                : SEGMENTED_IDLE
            )}
          >
            {icon}
            <span className="truncate">{text}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * Single top-bar appearance switcher: Sun / Moon trigger opening one compact
 * popover with Mode (Light / Dark), Contrast (Crisp / Balanced / Soft), a base
 * swatch row, and an accent swatch row.
 */
export function ThemeSwitcher({ className }: { className?: string }) {
  const {
    mode,
    setMode,
    modes,
    scheme,
    colorTheme,
    setColorTheme,
    themes,
    colorGray,
    setColorGray,
    grays,
    colorContrast,
    setColorContrast,
    contrasts,
  } = useColorTheme()
  const pathname = usePathname()
  const prevPathRef = React.useRef(pathname)
  useIsomorphicLayoutEffect(() => {
    if (prevPathRef.current === pathname) return
    prevPathRef.current = pathname
    if (pathname !== null) dismissShellOverlays("route")
  }, [pathname])
  const [open, setOpen] = React.useState(false)
  const [hoverTheme, setHoverTheme] = React.useState<string | null>(null)
  const [hoverGray, setHoverGray] = React.useState<string | null>(null)

  const swatchMode = scheme
  const modeOptions = React.useMemo(
    () =>
      modes.map(({ id, label }) => {
        const Icon = MODE_ICON[id]
        return { id, label, icon: <Icon className={ICON} aria-hidden /> }
      }),
    [modes]
  )
  const contrastOptions = React.useMemo(
    () => contrasts.map(({ id, label }) => ({ id, label, icon: null })),
    [contrasts]
  )
  const activeTheme = getThemeMeta(colorTheme)

  const accentRoving = useRovingRadioGroup({
    count: themes.length,
    activeIndex: themes.findIndex((item) => item.id === colorTheme),
    onSelect: (index) => {
      const next = themes[index]
      if (next) setColorTheme(next.id)
    },
  })

  const grayRoving = useRovingRadioGroup({
    count: grays.length,
    activeIndex: grays.findIndex((item) => item.id === colorGray),
    onSelect: (index) => {
      const next = grays[index]
      if (next) setColorGray(next.id)
    },
  })

  const ModeIcon = MODE_ICON[mode]
  const activeModeLabel =
    modes.find((item) => item.id === mode)?.label ?? mode
  const triggerLabel = `Appearance (${activeTheme.label}, ${activeModeLabel})`

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setHoverTheme(null)
          setHoverGray(null)
        }
      }}
    >
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={triggerLabel}
                  aria-keyshortcuts="D"
                  className={cn("size-8", className)}
                >
                  <ModeIcon className="size-4" aria-hidden="true" />
                </Button>
              }
            />
          }
        />
        {/* D flips light and dark anywhere (ThemeProvider). */}
        <TooltipContent side="bottom" align="end">
          Appearance <Kbd>D</Kbd>
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        align="end"
        collisionPadding={16}
        aria-label="Appearance"
        className="w-76 max-w-[calc(100vw-2rem)] gap-3 pointer-coarse:w-80"
      >
        <PillRadios
          label="Color mode"
          options={modeOptions}
          value={mode}
          onChange={setMode}
        />

        <div className="grid gap-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-medium text-muted-foreground">
              Contrast
            </span>
          </div>
          <PillRadios
            label="Contrast"
            options={contrastOptions}
            value={colorContrast}
            onChange={setColorContrast}
          />
        </div>

        <div className="grid gap-3 border-t border-border pt-3">
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                Base
              </span>
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {hoverGray ?? getGrayMeta(colorGray).label}
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label="Base"
              onKeyDown={grayRoving.onKeyDown}
              className="grid grid-cols-[auto_1px_minmax(0,1fr)] items-center gap-x-1.5 pointer-coarse:grid-cols-4 pointer-coarse:place-items-center pointer-coarse:gap-x-0"
            >
              {grays.slice(0, 1).map((gray) => {
                const selected = gray.id === colorGray
                return (
                  <div
                    key={gray.id}
                    className="flex w-8 items-center justify-center pointer-coarse:h-10 pointer-coarse:w-auto"
                  >
                    <button
                      ref={(el) => {
                        grayRoving.refs.current[0] = el
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={gray.label}
                      tabIndex={grayRoving.tabStop === 0 ? 0 : -1}
                      onMouseEnter={() => setHoverGray(gray.label)}
                      onMouseLeave={() => setHoverGray(null)}
                      onClick={() => setColorGray(gray.id)}
                      style={{
                        backgroundColor:
                          gray.swatches[swatchMode][colorContrast].fill,
                        color: gray.swatches[swatchMode][colorContrast].ink,
                      }}
                      className={cn(
                        "touch-hit relative inline-flex size-6 cursor-pointer items-center justify-center rounded-full ring-1 ring-swatch-line transition-transform duration-100 hover:scale-105",
                        SWATCH_FOCUS,
                        selected &&
                          "ring-2 ring-foreground ring-offset-2 ring-offset-popover focus-visible:outline-offset-4"
                      )}
                    >
                      {selected ? (
                        <CheckIcon className="size-3" aria-hidden="true" />
                      ) : null}
                    </button>
                  </div>
                )
              })}
              <span
                aria-hidden="true"
                className="h-5 w-px bg-border pointer-coarse:hidden"
              />
              <div className="grid grid-cols-7 place-items-center gap-x-1.5 gap-y-2.5 pointer-coarse:contents">
                {grays.slice(1).map((gray, offset) => {
                  const index = offset + 1
                  const selected = gray.id === colorGray
                  return (
                    <div
                      key={gray.id}
                      className="flex items-center justify-center pointer-coarse:h-10"
                    >
                      <button
                        ref={(el) => {
                          grayRoving.refs.current[index] = el
                        }}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={gray.label}
                        tabIndex={index === grayRoving.tabStop ? 0 : -1}
                        onMouseEnter={() => setHoverGray(gray.label)}
                        onMouseLeave={() => setHoverGray(null)}
                        onClick={() => setColorGray(gray.id)}
                        style={{
                          backgroundColor:
                            gray.swatches[swatchMode][colorContrast].fill,
                          color: gray.swatches[swatchMode][colorContrast].ink,
                        }}
                        className={cn(
                          "touch-hit relative inline-flex size-6 cursor-pointer items-center justify-center rounded-full ring-1 ring-swatch-line transition-transform duration-100 hover:scale-105",
                          SWATCH_FOCUS,
                          selected &&
                            "ring-2 ring-foreground ring-offset-2 ring-offset-popover focus-visible:outline-offset-4"
                        )}
                      >
                        {selected ? (
                          <CheckIcon className="size-3" aria-hidden="true" />
                        ) : null}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                Accent
              </span>
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {hoverTheme ?? activeTheme.label}
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label="Color theme"
              onKeyDown={accentRoving.onKeyDown}
              className="grid grid-cols-[auto_1px_minmax(0,1fr)] items-start gap-x-1.5 pointer-coarse:grid-cols-7 pointer-coarse:place-items-center pointer-coarse:gap-x-0"
            >
              {themes.slice(0, 1).map((preset) => {
                const selected = preset.id === colorTheme
                const isAsh = preset.id === "ash"
                const { fill: swatch, ink } =
                  preset.swatches[swatchMode][colorContrast]
                return (
                  <div
                    key={preset.id}
                    className="flex w-8 items-center justify-center pointer-coarse:h-10 pointer-coarse:w-auto"
                  >
                    <button
                      ref={(el) => {
                        accentRoving.refs.current[0] = el
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={preset.label}
                      tabIndex={accentRoving.tabStop === 0 ? 0 : -1}
                      onMouseEnter={() => setHoverTheme(preset.label)}
                      onMouseLeave={() => setHoverTheme(null)}
                      onClick={() => setColorTheme(preset.id)}
                      style={{
                        backgroundColor: isAsh ? "var(--foreground)" : swatch,
                        color: isAsh ? "var(--card)" : ink,
                      }}
                      className={cn(
                        "touch-hit relative inline-flex size-6 cursor-pointer items-center justify-center rounded-full ring-1 ring-swatch-line transition-transform duration-100 hover:scale-105",
                        SWATCH_FOCUS,
                        selected &&
                          "ring-2 ring-foreground ring-offset-2 ring-offset-popover focus-visible:outline-offset-4"
                      )}
                    >
                      {selected ? (
                        <CheckIcon className="size-3" aria-hidden="true" />
                      ) : null}
                    </button>
                  </div>
                )
              })}
              <span
                aria-hidden="true"
                className="my-0.5 w-px self-stretch bg-border pointer-coarse:hidden"
              />
              <div className="grid grid-cols-7 place-items-center gap-x-1.5 gap-y-2.5 pointer-coarse:contents">
                {themes.slice(1).map((preset, offset) => {
                  const index = offset + 1
                  const selected = preset.id === colorTheme
                  const isAsh = preset.id === "ash"
                  const { fill: swatch, ink } =
                    preset.swatches[swatchMode][colorContrast]
                  return (
                    <div
                      key={preset.id}
                      className="flex items-center justify-center pointer-coarse:h-10"
                    >
                      <button
                        ref={(el) => {
                          accentRoving.refs.current[index] = el
                        }}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={preset.label}
                        tabIndex={index === accentRoving.tabStop ? 0 : -1}
                        onMouseEnter={() => setHoverTheme(preset.label)}
                        onMouseLeave={() => setHoverTheme(null)}
                        onClick={() => setColorTheme(preset.id)}
                        style={{
                          backgroundColor: isAsh ? "var(--foreground)" : swatch,
                          color: isAsh ? "var(--card)" : ink,
                        }}
                        className={cn(
                          "touch-hit relative inline-flex size-6 cursor-pointer items-center justify-center rounded-full ring-1 ring-swatch-line transition-transform duration-100 hover:scale-105",
                          SWATCH_FOCUS,
                          selected &&
                            "ring-2 ring-foreground ring-offset-2 ring-offset-popover focus-visible:outline-offset-4"
                        )}
                      >
                        {selected ? (
                          <CheckIcon className="size-3" aria-hidden="true" />
                        ) : null}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
