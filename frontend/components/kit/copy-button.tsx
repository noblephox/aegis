"use client"

import { useEffect, useRef, useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** Copies `value`; the icon turns into a check for 1.6s. */
export function CopyButton({
  value,
  label,
  text,
  size,
  variant = "ghost",
  onCopy,
  className,
  "aria-label": ariaLabel,
}: {
  value: string
  /** What is copied, for the accessible name: "Copy {label}". */
  label: string
  /** Visible caption, when two copy buttons sit side by side. */
  text?: string
  size?: React.ComponentProps<typeof Button>["size"]
  variant?: React.ComponentProps<typeof Button>["variant"]
  /** Optional custom copy handler (e.g. secret clipboard auto-clear). Return `false` to skip copied tick. */
  onCopy?: (value: string) => Promise<boolean | void> | boolean | void
  className?: string
  "aria-label"?: string
}) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )

  async function copy() {
    if (onCopy) {
      const ok = await onCopy(value)
      if (ok === false) return
    } else {
      try {
        await navigator.clipboard.writeText(value)
      } catch {
        // No permission or an insecure context: say so rather than doing nothing.
        toast.add({ title: `Could not copy ${label}`, type: "error" })
        return
      }
    }
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1600)
  }

  const isColoredVariant =
    variant === "default" ||
    variant === "destructive" ||
    variant === "outline-danger" ||
    variant === "ghost-danger"
  const iconAttr = text ? "inline-start" : undefined
  const button = (
    <Button
      variant={variant}
      size={size ?? (text ? "default" : "icon-xs")}
      className={className}
      onClick={copy}
      aria-label={ariaLabel ?? (text ? undefined : `Copy ${label}`)}
    >
      <span
        data-icon={iconAttr}
        aria-hidden
        className="inline-grid place-items-center"
      >
        <CopyIcon
          className={cn(
            "col-start-1 row-start-1 transition-[scale,opacity] duration-150 ease-out",
            copied ? "scale-50 opacity-0" : "scale-100 opacity-100"
          )}
        />
        <CheckIcon
          data-copy-tick=""
          className={cn(
            "col-start-1 row-start-1 transition-[scale,opacity] duration-150 ease-out",
            isColoredVariant ? "text-current" : "text-ok-icon",
            copied ? "scale-100 opacity-100" : "scale-50 opacity-0"
          )}
        />
      </span>
      {text ? (
        <span className="inline-grid text-left">
          <span
            aria-hidden={copied || undefined}
            className={cn(
              "col-start-1 row-start-1 transition-[opacity,visibility] duration-150 ease-out",
              copied && "invisible opacity-0"
            )}
          >
            {text}
          </span>
          <span
            aria-hidden={!copied || undefined}
            className={cn(
              "col-start-1 row-start-1 transition-[opacity,visibility] duration-150 ease-out",
              !copied && "invisible opacity-0"
            )}
          >
            Copied
          </span>
        </span>
      ) : null}
    </Button>
  )

  return (
    <>
      {text ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger closeOnClick={false} render={button} />
          <TooltipContent>{copied ? "Copied" : `Copy ${label}`}</TooltipContent>
        </Tooltip>
      )}
      {/* Outside the button: a labelled button’s contents are not read. */}
      <span className="sr-only" aria-live="polite">
        {copied ? `Copied ${label}` : ""}
      </span>
    </>
  )
}
