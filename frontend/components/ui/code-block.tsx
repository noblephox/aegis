"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { CheckIcon, CopyIcon } from "lucide-react"

const codeBlockVariants = cva(
  // Local edit: overflow-clip + WCAG AA text-danger-fg + isolated action ink.
  "group/code-block relative flex w-full min-w-0 flex-col overflow-clip rounded-lg text-sm transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] has-[>[data-slot=code-block-content]:focus-visible]:ring-3 data-[size=sm]:text-xs",
  {
    variants: {
      variant: {
        default:
          "border border-border bg-control-readonly text-foreground has-[>[data-slot=code-block-content]:focus-visible]:border-ring has-[>[data-slot=code-block-content]:focus-visible]:ring-halo",
        destructive:
          "border border-danger-edge bg-danger-bg text-danger-fg has-[>[data-slot=code-block-content]:focus-visible]:border-danger-line has-[>[data-slot=code-block-content]:focus-visible]:ring-danger-ring",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function CodeBlock({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof codeBlockVariants> & { size?: "default" | "sm" | "lg" }) {
  return (
    <div
      data-slot="code-block"
      data-variant={variant}
      data-size={size}
      className={cn(codeBlockVariants({ variant }), className)}
      {...props}
    />
  )
}

function CodeBlockHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-header"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:py-2 group-data-[variant=destructive]/code-block:border-danger-edge group-data-[variant=destructive]/code-block:text-danger-fg *:has-[>[data-slot=code-block-title]]:min-w-0 pointer-coarse:min-h-10.5",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockTitle({
  className,
  children,
  onMouseEnter,
  ...props
}: React.ComponentProps<"div">) {
  const parts = React.Children.toArray(children)
  const hasElement = parts.some((part) => React.isValidElement(part))
  return (
    <div
      data-slot="code-block-title"
      onMouseEnter={(event) => {
        onMouseEnter?.(event)
        const el = event.currentTarget
        const textNode =
          el.querySelector<HTMLElement>("[data-slot=code-block-title-text]") ??
          el
        textNode.title =
          textNode.scrollWidth > textNode.clientWidth + 1
            ? (textNode.textContent ?? "")
            : ""
      }}
      className={cn(
        "flex min-w-0 items-center gap-1.5 font-sans text-sm font-medium text-foreground group-data-[size=sm]/code-block:text-xs group-data-[variant=destructive]/code-block:text-danger-fg [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        className
      )}
      {...props}
    >
      {hasElement ? (
        parts.map((part, index) =>
          typeof part === "string" || typeof part === "number" ? (
            <span
              key={index}
              data-slot="code-block-title-text"
              className="min-w-0 truncate"
            >
              {part}
            </span>
          ) : (
            part
          )
        )
      ) : (
        <span data-slot="code-block-title-text" className="min-w-0 truncate">
          {children}
        </span>
      )}
    </div>
  )
}

function CodeBlockActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-actions"
      className={cn(
        // Touch: zero negative margin in headers so a button's 40px hit area clears
        // the block's overflow-clip edges; headerless floating actions keep 8px inset.
        "relative z-10 -my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1 pointer-fine:group-data-[size=sm]/code-block:in-data-[slot=code-block-header]:-me-1 pointer-coarse:my-0 pointer-coarse:me-0 [[data-slot=code-block]>&]:absolute [[data-slot=code-block]>&]:top-2 [[data-slot=code-block]>&]:right-2 [[data-slot=code-block]>&]:z-10 [[data-slot=code-block]>&]:m-0 [[data-slot=code-block]>&]:opacity-0 [[data-slot=code-block]>&]:transition-opacity [[data-slot=code-block]>&]:group-focus-within/code-block:opacity-100 [[data-slot=code-block]>&]:group-hover/code-block:opacity-100 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:top-1.5 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:right-1.5 [[data-slot=code-block]>&]:pointer-coarse:opacity-100 pointer-coarse:group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:top-2 pointer-coarse:group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:right-2",
        className
      )}
      {...props}
    />
  )
}

const COPY_RESET_MS = 1600

function CodeBlockCopyButton({
  value,
  label = "code",
  variant = "ghost",
  size = "icon-xs",
  className,
  onClick,
  "aria-label": ariaLabel,
  ...props
}: React.ComponentProps<typeof Button> & {
  value: string
  /** What is copied, for the tooltip, accessible name, and error toast ("Copy {label}"). */
  label?: string
}) {
  const [copied, setCopied] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )

  const copy: NonNullable<React.ComponentProps<typeof Button>["onClick"]> = async (
    event
  ) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      // No permission or an insecure context: say so rather than doing nothing.
      toast.add({ title: `Couldn’t copy ${label}`, type: "error" })
      return
    }
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), COPY_RESET_MS)
  }

  const isColoredVariant =
    variant === "default" ||
    variant === "destructive" ||
    variant === "outline-danger" ||
    variant === "ghost-danger"
  const button = (
    <Button
      data-slot="code-block-copy-button"
      data-copied={copied || undefined}
      variant={variant}
      size={size}
      aria-label={ariaLabel ?? `Copy ${label}`}
      className={cn(
        !isColoredVariant &&
          "text-foreground group-data-[variant=destructive]/code-block:text-current group-data-[variant=destructive]/code-block:not-disabled:not-aria-disabled:hover:text-danger-fg",
        className
      )}
      onClick={copy}
      {...props}
    >
      <span aria-hidden className="inline-grid place-items-center">
        <CopyIcon
          className={cn(
            "col-start-1 row-start-1 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            copied ? "scale-50 opacity-0" : "scale-100 opacity-100"
          )}
        />
        <CheckIcon
          data-copy-tick=""
          className={cn(
            "col-start-1 row-start-1 transition-[scale,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            isColoredVariant ? "text-current" : "text-ok-icon",
            copied ? "scale-100 opacity-100" : "scale-50 opacity-0"
          )}
        />
      </span>
    </Button>
  )

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          closeOnClick={false}
          data-slot="code-block-copy-button"
          render={button}
        />
        <TooltipContent>{copied ? "Copied" : `Copy ${label}`}</TooltipContent>
      </Tooltip>
      <span aria-live="polite" className="sr-only">
        {copied ? `Copied ${label}` : ""}
      </span>
    </>
  )
}

function CodeBlockContent({
  className,
  children,
  style,
  wrap = false,
  lineNumbers = false,
  startLine = 1,
  ...props
}: React.ComponentProps<"pre"> & {
  wrap?: boolean
  lineNumbers?: boolean
  startLine?: number
}) {
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap || undefined}
      data-numbered={lineNumbers || undefined}
      dir="ltr"
      translate="no"
      tabIndex={0}
      style={{ counterReset: `line ${startLine - 1}`, ...style }}
      className={cn(
        "min-h-0 min-w-0 overflow-auto px-3 py-3 text-start font-mono text-xs leading-5 outline-none supports-[animation-timeline:scroll()]:scroll-fade-xy [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)] group-has-data-[slot=code-block-footer]/code-block:pb-2 group-has-[>[data-slot=code-block-actions]]/code-block:pe-10 group-data-[size=lg]/code-block:text-sm group-data-[size=lg]/code-block:leading-relaxed group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:py-2.5 group-data-[size=sm]/code-block:group-has-data-[slot=code-block-footer]/code-block:pb-1.5 group-data-[size=sm]/code-block:group-has-[>[data-slot=code-block-actions]]/code-block:pe-9 data-wrap:wrap-break-word data-wrap:whitespace-pre-wrap data-wrap:supports-[animation-timeline:scroll()]:scroll-fade-y",
        className
      )}
      {...props}
    >
      <code
        data-slot="code-block-code"
        translate="no"
        className="grid min-h-lh min-w-max content-start in-data-numbered:grid-cols-[auto_1fr] in-data-wrap:min-w-0"
      >
        {lineNumbers && typeof children === "string"
          ? children
              .replace(/\n$/, "")
              .split("\n")
              .map((line, index) => (
                <CodeBlockLine key={index}>{line}</CodeBlockLine>
              ))
          : children}
      </code>
    </pre>
  )
}

const codeBlockLineVariants = cva(
  "relative -mx-3 block min-h-lh px-3 group-has-[>[data-slot=code-block-actions]]/code-block:-me-10 group-has-[>[data-slot=code-block-actions]]/code-block:pe-10 group-data-[size=sm]/code-block:-mx-2.5 group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:group-has-[>[data-slot=code-block-actions]]/code-block:-me-9 group-data-[size=sm]/code-block:group-has-[>[data-slot=code-block-actions]]/code-block:pe-9 before:min-w-6 before:text-end before:text-placeholder group-data-[variant=destructive]/code-block:before:text-danger-fg after:absolute after:start-1 after:top-0 after:text-muted-foreground group-data-[variant=destructive]/code-block:after:text-danger-fg after:select-none in-data-numbered:col-span-2 in-data-numbered:grid in-data-numbered:grid-cols-subgrid in-data-numbered:gap-x-3 in-data-numbered:[counter-increment:line] in-data-numbered:before:content-[counter(line)] in-data-numbered:before:select-none in-data-numbered:supports-[content:counter(line)_/_'']:before:content-[counter(line)_/_'']",
  {
    variants: {
      variant: {
        default: "",
        // Local edit: semantic ok/danger diff line tones.
        added:
          "bg-ok-bg not-in-data-numbered:ps-5 group-data-[size=sm]/code-block:not-in-data-numbered:ps-5 before:text-muted-foreground after:text-ok-fg after:content-['+']",
        removed:
          "bg-danger-bg not-in-data-numbered:ps-5 group-data-[size=sm]/code-block:not-in-data-numbered:ps-5 before:text-muted-foreground after:text-danger-fg after:content-['−']",
        highlighted: "bg-code-highlight before:text-muted-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function CodeBlockLine({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof codeBlockLineVariants>) {
  // An empty line holds a newline so copying a selection keeps blank lines.
  const empty =
    children === undefined ||
    children === null ||
    children === "" ||
    (Array.isArray(children) && children.length === 0)

  return (
    <span
      data-slot="code-block-line"
      data-variant={variant}
      className={cn(codeBlockLineVariants({ variant }), className)}
      {...props}
    >
      <span data-slot="code-block-line-content" className="min-w-0">
        {empty ? "\n" : children}
      </span>
    </span>
  )
}

function CodeBlockFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-footer"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 px-3 pb-3 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:pb-2.5 group-data-[variant=destructive]/code-block:text-danger-fg",
        className
      )}
      {...props}
    />
  )
}

export {
  CodeBlock,
  CodeBlockHeader,
  CodeBlockTitle,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockContent,
  CodeBlockLine,
  CodeBlockFooter,
}
