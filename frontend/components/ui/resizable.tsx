"use client"

import * as React from "react"
import { cn } from "cn"
import * as ResizablePrimitive from "react-resizable-panels"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

function ResizablePanelGroup({
  className,
  ...props
}: ResizablePrimitive.GroupProps) {
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      className={cn(
        "flex h-full w-full aria-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    />
  )
}

function ResizablePanel({ ...props }: ResizablePrimitive.PanelProps) {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T) {
  if (!ref) return
  if (typeof ref === "function") ref(value)
  else ref.current = value
}

function ResizableHandle({
  withHandle,
  className,
  elementRef,
  disabled,
  ...props
}: ResizablePrimitive.SeparatorProps & {
  withHandle?: boolean
}) {
  const localRef = React.useRef<HTMLDivElement | null>(null)
  const fallbackNow =
    props["aria-valuenow"] !== undefined ? String(props["aria-valuenow"]) : "50"
  const fallbackMin =
    props["aria-valuemin"] !== undefined ? String(props["aria-valuemin"]) : "0"
  const fallbackMax =
    props["aria-valuemax"] !== undefined
      ? String(props["aria-valuemax"])
      : "100"

  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node
      assignRef(elementRef, node)
    },
    [elementRef]
  )

  // react-resizable-panels renders focusable role="separator" before its
  // ResizeObserver layout populates aria-valuenow; keep valid ARIA range attrs
  // present from the first frame while letting the library overwrite with live sizes.
  useIsomorphicLayoutEffect(() => {
    const el = localRef.current
    if (!el || disabled) return
    const ensureAria = () => {
      if (el.getAttribute("aria-valuenow") === null)
        el.setAttribute("aria-valuenow", fallbackNow)
      if (el.getAttribute("aria-valuemin") === null)
        el.setAttribute("aria-valuemin", fallbackMin)
      if (el.getAttribute("aria-valuemax") === null)
        el.setAttribute("aria-valuemax", fallbackMax)
    }
    ensureAria()
    if (typeof MutationObserver === "undefined") return
    const observer = new MutationObserver(ensureAria)
    observer.observe(el, {
      attributes: true,
      attributeFilter: ["aria-valuenow", "aria-valuemin", "aria-valuemax"],
    })
    return () => observer.disconnect()
  }, [disabled, fallbackNow, fallbackMin, fallbackMax])

  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      elementRef={setRef}
      disabled={disabled}
      className={cn(
        "group/handle relative flex w-px cursor-col-resize items-center justify-center bg-border ring-offset-background after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:cursor-row-resize aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-1 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2 [&[aria-orientation=horizontal]>div]:rotate-90",
        className
      )}
      {...props}
    >
      {withHandle && (
        <div className="z-10 flex h-6 w-1 shrink-0 rounded-lg bg-handle transition-colors duration-150 group-hover/handle:bg-handle-hover group-active/handle:bg-handle-active" />
      )}
    </ResizablePrimitive.Separator>
  )
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup }
