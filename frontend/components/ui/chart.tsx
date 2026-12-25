"use client"

import * as React from "react"
import { cn } from "cn"
import {
  Legend,
  ResponsiveContainer,
  Tooltip,
  type DefaultLegendContentProps,
  type DefaultTooltipContentProps,
  type TooltipValueType,
} from "recharts"

import { formatNumber } from "@/lib/format"
import { DURATION, EASE_OUT } from "@/lib/motion"

// Format: { THEME_NAME: CSS_SELECTOR }
const THEMES = { light: "", dark: ".dark" } as const

const INITIAL_DIMENSION = { width: 320, height: 200 } as const
type TooltipNameType = number | string
type ChartAnimationEasing = NonNullable<
  React.ComponentProps<typeof Tooltip>["animationEasing"]
>

// Recharts parses cubic-bezier(...) in both JS easing and tooltip CSS
// transitions even though its AnimationTiming type only lists keywords.
const CHART_ANIMATION_EASING = EASE_OUT as ChartAnimationEasing
const CHART_ANIMATION_DURATION = DURATION.chart
const CHART_TOOLTIP_DURATION = DURATION.quick
// Hover-intent delay on cold entry so sweeping the pointer across a donut or
// chart never blinks tooltips; moving across adjacent slices within the warm
// window stays instant.
const CHART_TOOLTIP_OPEN_DELAY = 160
const CHART_TOOLTIP_WARM_WINDOW = 260

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"
// Some environments (older webviews, test DOMs) have no matchMedia.
const reducedMotionMedia = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null
const subscribeReducedMotion = (notify: () => void) => {
  const query = reducedMotionMedia()
  query?.addEventListener("change", notify)
  return () => query?.removeEventListener("change", notify)
}

function usePrefersReducedMotion() {
  return React.useSyncExternalStore(
    subscribeReducedMotion,
    () => reducedMotionMedia()?.matches ?? false,
    () => false
  )
}

/**
 * Returns true while a chart's current data `signature` is drawing in, then
 * latches to false once the draw-in window completes so unrelated parent
 * re-renders never replay Recharts' JavascriptAnimate.
 */
function useChartAnimateOnce(
  signature: string,
  reducedMotion?: boolean,
  duration: number = CHART_ANIMATION_DURATION
) {
  const prefersReduced = usePrefersReducedMotion()
  const reduced = reducedMotion ?? prefersReduced
  const [settled, setSettled] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (reduced || settled === signature) return
    const timer = window.setTimeout(() => {
      setSettled(signature)
    }, duration + 100)
    return () => window.clearTimeout(timer)
  }, [signature, reduced, settled, duration])

  return !reduced && settled !== signature
}

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode
    icon?: React.ComponentType
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  )
>

type ChartContextProps = {
  config: ChartConfig
}

const ChartContext = React.createContext<ChartContextProps | null>(null)

function useChart() {
  const context = React.useContext(ChartContext)

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />")
  }

  return context
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

function ChartContainer({
  id,
  className,
  children,
  config,
  initialDimension = INITIAL_DIMENSION,
  ref,
  ...props
}: React.ComponentProps<"div"> & {
  config: ChartConfig
  children: React.ComponentProps<typeof ResponsiveContainer>["children"]
  initialDimension?: {
    width: number
    height: number
  }
}) {
  const uniqueId = React.useId()
  // Only selector-safe characters, so the attribute and ChartStyle agree.
  const chartId = `chart-${id ?? uniqueId}`.replace(/[^A-Za-z0-9_-]/g, "")
  const contextValue = React.useMemo(() => ({ config }), [config])
  const hostRef = React.useRef<HTMLDivElement | null>(null)
  const [measured, setMeasured] = React.useState<{
    width: number
    height: number
  } | null>(null)
  const initialWidth = initialDimension.width
  const initialHeight = initialDimension.height

  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      hostRef.current = node
      if (typeof ref === "function") {
        ref(node)
      } else if (ref && "current" in ref) {
        ref.current = node
      }
    },
    [ref]
  )

  useIsomorphicLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const next = {
      width: rect.width > 0 ? Math.round(rect.width) : initialWidth,
      height: rect.height > 0 ? Math.round(rect.height) : initialHeight,
    }
    setMeasured((prev) => (prev !== null ? prev : next))
  }, [initialWidth, initialHeight])

  return (
    <ChartContext.Provider value={contextValue}>
      <div
        ref={setRefs}
        data-slot="chart"
        data-chart={chartId}
        className={cn(
          "flex aspect-video min-w-0 justify-center overflow-visible text-xs [&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground [&_.recharts-cartesian-axis-tick-value]:tabular-nums [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border [&_.recharts-curve.recharts-tooltip-cursor]:stroke-(--chart-cursor) [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-track [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-hover [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-area-area]:[fill-opacity:var(--chart-area)] [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden [&_[class^=recharts-zIndex-layer]]:outline-hidden [&_.recharts-tooltip-wrapper:has([data-slot=chart-tooltip][data-state=pending])]:invisible! [&_.recharts-tooltip-wrapper:has([data-slot=chart-tooltip][data-state=pending])]:transition-none! [&_.recharts-tooltip-wrapper:not(.recharts-tooltip-wrapper-left):not(.recharts-tooltip-wrapper-right)]:invisible! [&_.recharts-tooltip-wrapper:not(.recharts-tooltip-wrapper-left):not(.recharts-tooltip-wrapper-right)]:transition-none!",
          className
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        {measured ? (
          <ResponsiveContainer debounce={0} initialDimension={measured}>
            {children}
          </ResponsiveContainer>
        ) : null}
      </div>
    </ChartContext.Provider>
  )
}

// Keys and colours end up inside a <style> built as a string, and series keys
// can come from data. Anything that could close the rule or element is dropped.
const SAFE_KEY = /^[A-Za-z0-9_-]+$/
const SAFE_COLOR = /^[#(),.%/\s\w-]+$/

const ChartStyle = React.memo(function ChartStyle({
  id,
  config,
}: {
  id: string
  config: ChartConfig
}) {
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, "")
  const colorConfig = Object.entries(config).filter(
    ([key, config]) => SAFE_KEY.test(key) && (config.theme ?? config.color)
  )

  if (!colorConfig.length) {
    return null
  }

  return (
    <style
      dangerouslySetInnerHTML={{
        __html: Object.entries(THEMES)
          .map(
            ([theme, prefix]) => `
${prefix} [data-chart=${safeId}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color =
      itemConfig.theme?.[theme as keyof typeof itemConfig.theme] ??
      itemConfig.color
    return color && SAFE_COLOR.test(color)
      ? `  --color-${key}: ${color};`
      : null
  })
  .join("\n")}
}
`
          )
          .join("\n"),
      }}
    />
  )
})

function ChartTooltip({
  animationDuration = CHART_TOOLTIP_DURATION,
  animationEasing = CHART_ANIMATION_EASING,
  ...props
}: React.ComponentProps<typeof Tooltip>) {
  return (
    <Tooltip
      animationDuration={animationDuration}
      animationEasing={animationEasing}
      {...props}
    />
  )
}

function ChartTooltipContent({
  active,
  payload,
  className,
  indicator = "dot",
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  labelClassName,
  formatter,
  valueFormatter,
  color,
  nameKey,
  labelKey,
}: React.ComponentProps<typeof Tooltip> &
  React.ComponentProps<"div"> & {
    hideLabel?: boolean
    hideIndicator?: boolean
    indicator?: "line" | "dot" | "dashed"
    nameKey?: string
    labelKey?: string
    valueFormatter?: (
      value: TooltipValueType,
      dataKey: string
    ) => React.ReactNode
  } & Omit<
    DefaultTooltipContentProps<TooltipValueType, TooltipNameType>,
    "accessibilityLayer"
  >) {
  const { config } = useChart()

  const tooltipLabel = React.useMemo(() => {
    if (hideLabel || !payload?.length) {
      return null
    }

    const [item] = payload
    const key = `${labelKey ?? item?.dataKey ?? item?.name ?? "value"}`
    const itemConfig = getPayloadConfigFromPayload(config, item, key)
    const value =
      !labelKey && typeof label === "string"
        ? (config[label]?.label ?? label)
        : itemConfig?.label

    if (labelFormatter) {
      return (
        <div className={cn("font-medium tabular-nums", labelClassName)}>
          {labelFormatter(value, payload)}
        </div>
      )
    }

    if (!value) {
      return null
    }

    return (
      <div className={cn("font-medium tabular-nums", labelClassName)}>
        {value}
      </div>
    )
  }, [
    label,
    labelFormatter,
    payload,
    hideLabel,
    labelClassName,
    config,
    labelKey,
  ])

  const isActive = Boolean(active && payload?.length)
  const [shown, setShown] = React.useState(false)
  const [prevActive, setPrevActive] = React.useState(false)
  const wasShownRef = React.useRef(false)
  const warmUntilRef = React.useRef(0)

  if (isActive !== prevActive) {
    setPrevActive(isActive)
    if (!isActive && shown) {
      setShown(false)
    }
  }

  React.useEffect(() => {
    if (isActive) {
      if (shown) return
      if (Date.now() < warmUntilRef.current) {
        let frame2 = 0
        const frame1 = window.requestAnimationFrame(() => {
          // Wait one painted frame so Recharts' measured translate(...) commits
          // under transition-none before sliding transitions re-enable.
          frame2 = window.requestAnimationFrame(() => {
            wasShownRef.current = true
            setShown(true)
          })
        })
        return () => {
          window.cancelAnimationFrame(frame1)
          window.cancelAnimationFrame(frame2)
        }
      }
      const timer = window.setTimeout(() => {
        wasShownRef.current = true
        setShown(true)
      }, CHART_TOOLTIP_OPEN_DELAY)
      return () => window.clearTimeout(timer)
    }
    if (wasShownRef.current) {
      wasShownRef.current = false
      warmUntilRef.current = Date.now() + CHART_TOOLTIP_WARM_WINDOW
    }
  }, [isActive, shown])

  if (!isActive || !payload?.length) {
    return null
  }

  const nestLabel = payload.length === 1 && indicator !== "dot"

  return (
    <div
      data-slot="chart-tooltip"
      data-state={shown ? "open" : "pending"}
      className={cn(
        "grid min-w-32 items-start gap-1.5 rounded-lg border border-popup-line bg-popover bg-clip-border px-2.5 py-1.5 text-xs text-popover-foreground shadow-popup outline-hidden",
        shown
          ? "animate-in fade-in-0 zoom-in-95 duration-100 ease-out motion-reduce:animate-none"
          : "invisible opacity-0",
        className
      )}
    >
      {!nestLabel ? tooltipLabel : null}
      <div className="grid gap-1.5">
        {payload
          .filter((item) => item.type !== "none")
          .map((item, index) => {
            const key = `${nameKey ?? item.name ?? item.dataKey ?? "value"}`
            const itemConfig = getPayloadConfigFromPayload(config, item, key)
            const indicatorColor = color ?? item.payload?.fill ?? item.color
            const customRow =
              formatter && item?.value !== undefined && item.name
                ? formatter(item.value, item.name, item, index, item.payload)
                : undefined

            return (
              <div
                key={index}
                className={cn(
                  "flex w-full flex-wrap items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5 [&>svg]:text-muted-foreground",
                  indicator === "dot" && "items-center"
                )}
              >
                {customRow !== undefined ? (
                  customRow
                ) : (
                  <>
                    {itemConfig?.icon ? (
                      <itemConfig.icon />
                    ) : (
                      !hideIndicator && (
                        <div
                          className={cn(
                            "shrink-0 rounded-xs border-(--color-border) bg-(--color-bg)",
                            {
                              "size-2": indicator === "dot",
                              "w-1": indicator === "line",
                              "w-0 border-[1.5px] border-dashed bg-transparent":
                                indicator === "dashed",
                              "my-0.5": nestLabel && indicator === "dashed",
                            }
                          )}
                          style={
                            {
                              "--color-bg": indicatorColor,
                              "--color-border": indicatorColor,
                            } as React.CSSProperties
                          }
                        />
                      )
                    )}
                    <div
                      className={cn(
                        "flex flex-1 justify-between gap-4 leading-none",
                        nestLabel ? "items-end" : "items-center"
                      )}
                    >
                      <div className="grid gap-1.5">
                        {nestLabel ? tooltipLabel : null}
                        <span className="text-muted-foreground">
                          {itemConfig?.label ?? item.name}
                        </span>
                      </div>
                      {item.value != null && (
                        // Local edit: in the UI font, as every figure.
                        <span
                          data-slot="chart-tooltip-value"
                          className="font-medium text-foreground tabular-nums"
                        >
                          {valueFormatter
                            ? valueFormatter(
                                item.value,
                                String(item.dataKey ?? item.name ?? "")
                              )
                            : typeof item.value === "number"
                              ? formatNumber(item.value)
                              : String(item.value)}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            )
          })}
      </div>
    </div>
  )
}

const ChartLegend = Legend

function ChartLegendContent({
  className,
  hideIcon = false,
  payload,
  verticalAlign = "bottom",
  nameKey,
}: React.ComponentProps<"div"> & {
  hideIcon?: boolean
  nameKey?: string
} & DefaultLegendContentProps) {
  const { config } = useChart()

  if (!payload?.length) {
    return null
  }

  return (
    <div
      className={cn(
        // Local edit: muted, like every other chart label.
        "flex items-center justify-center gap-4 text-muted-foreground",
        verticalAlign === "top" ? "pb-3" : "pt-3",
        className
      )}
    >
      {payload
        .filter((item) => item.type !== "none")
        .map((item, index) => {
          const key = `${nameKey ?? item.dataKey ?? "value"}`
          const itemConfig = getPayloadConfigFromPayload(config, item, key)

          return (
            <div
              key={index}
              className={cn(
                "flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-muted-foreground"
              )}
            >
              {!hideIcon ? (
                itemConfig?.icon ? (
                  <itemConfig.icon />
                ) : (
                  <div
                    className="size-2 shrink-0 rounded-xs"
                    style={{
                      backgroundColor: item.color,
                    }}
                  />
                )
              ) : null}
              {itemConfig?.label}
            </div>
          )
        })}
    </div>
  )
}

function getPayloadConfigFromPayload(
  config: ChartConfig,
  payload: unknown,
  key: string
) {
  if (typeof payload !== "object" || payload === null) {
    return undefined
  }

  const payloadPayload =
    "payload" in payload &&
    typeof payload.payload === "object" &&
    payload.payload !== null
      ? payload.payload
      : undefined

  let configLabelKey: string = key

  if (
    key in payload &&
    typeof payload[key as keyof typeof payload] === "string"
  ) {
    configLabelKey = payload[key as keyof typeof payload] as string
  } else if (
    payloadPayload &&
    key in payloadPayload &&
    typeof payloadPayload[key as keyof typeof payloadPayload] === "string"
  ) {
    configLabelKey = payloadPayload[
      key as keyof typeof payloadPayload
    ] as string
  }

  return configLabelKey in config ? config[configLabelKey] : config[key]
}

export {
  CHART_ANIMATION_DURATION,
  CHART_ANIMATION_EASING,
  CHART_TOOLTIP_DURATION,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
  useChartAnimateOnce,
  usePrefersReducedMotion,
}
