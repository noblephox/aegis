import * as React from "react"
import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { mergeProps } from "@base-ui/react/merge-props"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { labelContent } from "@/lib/label-content"

// Touch: a button with a word, or an outline around its icon, is 40px high, like
// the fields and pills beside it; its place adds nothing. Bare icons and the
// small sizes keep their look: `touch-hit` gives them a 40px hit area
// (app/kit.css); `relative` places it (a className's position wins).
// The fill runs under the edge (`bg-clip-border`): beside it, the rounded corners
// let the ground through as a thin dark line.
const buttonVariants = cva(
  "group/button touch-hit relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-clip-border text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity] duration-150 ease-out outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-halo disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) aria-disabled:cursor-not-allowed aria-disabled:opacity-(--disabled-opacity) aria-invalid:border-danger-line [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // Painted 1px smaller than its box on every side (a clear border the fill
        // stops at): beside outlined buttons, whose edge is thin and grey, a fill of
        // the same size looks larger. Disabled it is outlined, of the same size.
        default:
          "bg-primary bg-clip-padding text-primary-foreground not-disabled:not-aria-disabled:hover:bg-primary-hover focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground focus-visible:outline-solid disabled:border-input disabled:bg-control-disabled disabled:bg-clip-border disabled:text-foreground aria-disabled:border-input aria-disabled:bg-control-disabled aria-disabled:bg-clip-border aria-disabled:text-foreground",
        outline:
          "border-input bg-control shadow-control not-disabled:not-aria-disabled:hover:bg-control-hover not-disabled:not-aria-disabled:hover:text-foreground not-disabled:not-aria-disabled:not-data-disclosure-toggle:aria-expanded:bg-control-hover not-disabled:not-aria-disabled:not-data-disclosure-toggle:aria-expanded:text-foreground not-disabled:not-aria-disabled:aria-pressed:bg-control-on not-disabled:not-aria-disabled:aria-pressed:text-foreground not-disabled:not-aria-disabled:aria-pressed:not-focus-visible:border-control-set-line not-disabled:not-aria-disabled:aria-pressed:hover:bg-control-on",
        secondary:
          "bg-secondary text-secondary-foreground not-disabled:not-aria-disabled:hover:bg-secondary-hover disabled:border-input disabled:bg-control-disabled disabled:text-foreground aria-disabled:border-input aria-disabled:bg-control-disabled aria-disabled:text-foreground not-disabled:not-aria-disabled:aria-expanded:bg-secondary-hover not-disabled:not-aria-disabled:aria-expanded:text-secondary-foreground",
        // A read-only label that is also a button:
        // the tag's fill in a pressable's outline, the hover step on hover and open.
        label:
          "border-action-line bg-label text-label-fg not-disabled:not-aria-disabled:hover:bg-label-hover not-disabled:not-aria-disabled:hover:text-foreground disabled:border-input disabled:bg-control-disabled disabled:text-foreground aria-disabled:border-input aria-disabled:bg-control-disabled aria-disabled:text-foreground not-disabled:not-aria-disabled:aria-expanded:bg-label-hover not-disabled:not-aria-disabled:aria-expanded:text-foreground",
        ghost:
          "not-disabled:not-aria-disabled:hover:bg-hover not-disabled:not-aria-disabled:hover:text-foreground not-disabled:not-aria-disabled:not-data-disclosure-toggle:aria-expanded:bg-hover not-disabled:not-aria-disabled:not-data-disclosure-toggle:aria-expanded:text-foreground not-disabled:not-aria-disabled:aria-pressed:bg-selected not-disabled:not-aria-disabled:aria-pressed:text-foreground not-disabled:not-aria-disabled:aria-pressed:hover:bg-selected",
        // A control holding an applied value (filter pill trigger, columns with
        // hidden columns): the set tier at rest, its own hover and open steps.
        set: "border-control-set-line bg-control-set text-foreground shadow-control not-disabled:not-aria-disabled:hover:bg-control-set-hover disabled:border-input not-disabled:not-aria-disabled:has-[[aria-expanded=true]]:bg-control-set-hover aria-disabled:border-input not-disabled:not-aria-disabled:aria-expanded:bg-control-set-hover",
        // A destructive action among neutral ones (bulk bar): neutral at rest,
        // the danger wash on hover. Uses danger-fg so rest & hover share one AA ink with zero lightness jump.
        "ghost-danger":
          "text-danger-fg not-disabled:not-aria-disabled:hover:bg-danger-bg not-disabled:not-aria-disabled:hover:text-danger-fg not-disabled:not-aria-disabled:focus-visible:border-danger-line not-disabled:not-aria-disabled:focus-visible:ring-danger-ring disabled:text-foreground aria-disabled:text-foreground not-disabled:not-aria-disabled:aria-expanded:bg-danger-bg not-disabled:not-aria-disabled:aria-expanded:text-danger-fg",
        "outline-danger":
          "border-input bg-control text-danger-fg shadow-control not-disabled:not-aria-disabled:hover:border-danger-button-edge not-disabled:not-aria-disabled:hover:bg-danger-bg not-disabled:not-aria-disabled:hover:text-danger-fg not-disabled:not-aria-disabled:focus-visible:border-danger-line not-disabled:not-aria-disabled:focus-visible:ring-danger-ring disabled:text-foreground aria-disabled:text-foreground not-disabled:not-aria-disabled:aria-expanded:bg-danger-bg not-disabled:not-aria-disabled:aria-expanded:text-danger-fg not-disabled:not-aria-disabled:aria-expanded:not-focus-visible:border-danger-button-edge",
        destructive:
          "border-danger-button-edge bg-danger-bg text-danger-fg not-disabled:not-aria-disabled:hover:bg-danger-bg-hover not-disabled:not-aria-disabled:focus-visible:border-danger-line not-disabled:not-aria-disabled:focus-visible:ring-danger-ring disabled:border-input disabled:bg-control-disabled disabled:text-foreground aria-disabled:border-input aria-disabled:bg-control-disabled aria-disabled:text-foreground not-disabled:not-aria-disabled:aria-expanded:bg-danger-bg-hover",
      },
      size: {
        default:
          "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 has-[>svg:first-child:not(:last-child)]:pl-2 has-[>svg:last-child:not(:first-child)]:pr-2 pointer-coarse:min-h-10",
        xs: "h-6 gap-1 rounded-md px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-md px-2.5 text-sm in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 has-[>svg:first-child:not(:last-child)]:pl-1.5 has-[>svg:last-child:not(:first-child)]:pr-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 has-[>svg:first-child:not(:last-child)]:pl-2.5 has-[>svg:last-child:not(:first-child)]:pr-2.5",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-md in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-md in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-9",
      },
    },
    compoundVariants: [
      {
        variant: "outline",
        size: "icon",
        className: "pointer-coarse:min-h-10 pointer-coarse:min-w-10",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function isLinkRender(
  render: ButtonPrimitive.Props["render"]
): render is React.ReactElement<Record<string, unknown>> {
  if (!React.isValidElement(render)) return false
  const renderProps = render.props
  if (typeof renderProps !== "object" || renderProps === null) return false
  const href = (renderProps as { href?: unknown }).href
  return typeof href === "string" || (typeof href === "object" && href !== null)
}

function mergeRefs<T>(
  a: React.Ref<T> | undefined,
  b: React.Ref<T> | undefined
): React.Ref<T> | undefined {
  if (!a) return b
  if (!b) return a
  return (value: T | null) => {
    const cleanA =
      typeof a === "function" ? a(value) : ((a.current = value), undefined)
    const cleanB =
      typeof b === "function" ? b(value) : ((b.current = value), undefined)
    if (typeof cleanA === "function" || typeof cleanB === "function") {
      return () => {
        if (typeof cleanA === "function") cleanA()
        if (typeof cleanB === "function") cleanB()
      }
    }
  }
}

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  // Base UI ButtonPrimitive with nativeButton={false} stamps role="button" and
  // intercepts Space on <a> links. Preserve real link semantics when rendering
  // a link element (`render={<Link href="..." />}` or `render={<a href="..." />}`).
  if (props.nativeButton === false && isLinkRender(props.render)) {
    const {
      render,
      nativeButton: _nativeButton,
      focusableWhenDisabled,
      disabled,
      children,
      ...rest
    } = props
    void _nativeButton
    const { ref, ...elementRest } = rest as typeof rest & {
      ref?: React.Ref<unknown>
    }
    const {
      className: renderClassName,
      children: renderChildren,
      ref: renderRef,
      ...otherRenderProps
    } = render.props as Record<string, unknown> & {
      className?: string
      children?: React.ReactNode
      ref?: React.Ref<unknown>
    }
    const baseProps: Record<string, unknown> = {
      "data-slot": "button",
      "data-variant": variant,
      "data-size": size,
      ...elementRest,
      ...(disabled
        ? {
            "aria-disabled": true,
            "data-disabled": "",
            tabIndex: focusableWhenDisabled ? (elementRest.tabIndex ?? 0) : -1,
          }
        : undefined),
    }
    const merged = mergeProps(baseProps, otherRenderProps) as Record<
      string,
      unknown
    >
    const resolvedClassName =
      typeof className === "function"
        ? className({ disabled: Boolean(disabled) })
        : className
    merged.className = cn(
      buttonVariants({ variant, size }),
      disabled && !focusableWhenDisabled && "pointer-events-none",
      resolvedClassName,
      renderClassName
    )
    const combinedRef = mergeRefs(ref, renderRef)
    if (combinedRef !== undefined) merged.ref = combinedRef
    return React.cloneElement(
      render,
      merged,
      labelContent(renderChildren ?? children)
    )
  }

  return (
    <ButtonPrimitive
      data-slot="button"
      // Local edit: the variant and size as attributes, so contexts (table cells,
      // overlay footers) can target a button kind without matching class names.
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {labelContent(props.children)}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants }
