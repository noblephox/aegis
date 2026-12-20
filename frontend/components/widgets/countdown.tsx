"use client"

import { useEffect, useRef, useState } from "react"
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react"

import { FIGURE } from "@/components/kit/stat"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * A timer that counts down: a maintenance window, a retry, a focus block.
 * Start, pause, and reset once it has moved. `onDone` fires at zero.
 */
export function Countdown({
  seconds,
  label,
  onDone,
  onRunningChange,
  className,
}: {
  /** Where it starts. */
  seconds: number
  /** Names the timer: "Maintenance window". */
  label: string
  onDone?: () => void
  /** Told whenever it starts or stops (to pause what it stands for). */
  onRunningChange?: (running: boolean) => void
  className?: string
}) {
  const safeSeconds = Number.isFinite(seconds)
    ? Math.max(0, Math.floor(seconds))
    : 0
  const [left, setLeft] = useState(safeSeconds)
  const [prevSeconds, setPrevSeconds] = useState(safeSeconds)
  const [running, setRunning] = useState(false)
  if (prevSeconds !== safeSeconds) {
    setPrevSeconds(safeSeconds)
    if (!running) {
      setLeft(safeSeconds)
    }
  }
  const onDoneRef = useRef(onDone)
  const onRunningChangeRef = useRef(onRunningChange)
  useEffect(() => {
    onDoneRef.current = onDone
    onRunningChangeRef.current = onRunningChange
  })
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      setLeft((current) => Math.max(0, current - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [running])
  useEffect(() => {
    if (!running || left !== 0) return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setRunning(false)
      onDoneRef.current?.()
    })
    return () => {
      cancelled = true
    }
  }, [running, left])
  useEffect(() => {
    onRunningChangeRef.current?.(running)
  }, [running])
  const hh = Math.floor(left / 3600)
  const mm = String(Math.floor((left % 3600) / 60)).padStart(2, "0")
  const ss = String(left % 60).padStart(2, "0")
  const display = hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
  return (
    <div
      role="timer"
      aria-label={label}
      data-slot="countdown"
      className={cn("@container/countdown min-w-0", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 @[15rem]/countdown:gap-4">
        <div className={cn(FIGURE, "shrink-0 leading-none")}>{display}</div>
        <div className="flex shrink-0 items-center gap-2">
          {left !== safeSeconds && !running ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Reset"
              onClick={() => setLeft(safeSeconds)}
            >
              <RotateCcwIcon aria-hidden />
            </Button>
          ) : null}
          <Button
            type="button"
            className="min-w-0 @[10rem]/countdown:min-w-24"
            disabled={left === 0}
            onClick={() => setRunning((on) => !on)}
          >
            {running ? (
              <>
                <PauseIcon data-icon="inline-start" aria-hidden />
                Pause
              </>
            ) : (
              <>
                <PlayIcon data-icon="inline-start" aria-hidden />
                {left === safeSeconds ? "Start" : "Resume"}
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  )
}
