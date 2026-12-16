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
  const [left, setLeft] = useState(seconds)
  const [running, setRunning] = useState(false)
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
  const mm = String(Math.floor(left / 60)).padStart(2, "0")
  const ss = String(left % 60).padStart(2, "0")
  return (
    <div
      role="timer"
      aria-label={label}
      data-slot="countdown"
      className={cn("flex items-center justify-between gap-4", className)}
    >
      <div className={cn(FIGURE, "leading-none")}>
        {mm}:{ss}
      </div>
      <div className="flex items-center gap-2">
        {left !== seconds && !running ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Reset"
            onClick={() => setLeft(seconds)}
          >
            <RotateCcwIcon aria-hidden />
          </Button>
        ) : null}
        <Button
          type="button"
          className="min-w-24"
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
              {left === seconds ? "Start" : "Resume"}
            </>
          )}
        </Button>
      </div>
    </div>
  )
}
