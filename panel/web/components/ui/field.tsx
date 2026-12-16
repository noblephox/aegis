"use client"

import { useCallback, useMemo, useRef } from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { CircleAlertIcon } from "lucide-react"

import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

function FieldSet({ className, ...props }: React.ComponentProps<"fieldset">) {
  return (
    <fieldset
      data-slot="field-set"
      className={cn(
        "flex flex-col gap-4 has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3",
        className
      )}
      {...props}
    />
  )
}

function FieldLegend({
  className,
  variant = "legend",
  ...props
}: React.ComponentProps<"legend"> & { variant?: "legend" | "label" }) {
  return (
    <legend
      data-slot="field-legend"
      data-variant={variant}
      className={cn(
        "data-[variant=label]:mb-1.5 data-[variant=label]:text-sm data-[variant=label]:font-medium data-[variant=legend]:mb-4 data-[variant=legend]:text-base data-[variant=legend]:leading-6 data-[variant=legend]:font-semibold",
        className
      )}
      {...props}
    />
  )
}

function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-group"
      className={cn(
        "group/field-group @container/field-group flex w-full flex-col gap-5 data-[slot=checkbox-group]:gap-3 *:data-[slot=field-group]:gap-4",
        className
      )}
      {...props}
    />
  )
}

const fieldVariants = cva(
  "group/field flex w-full gap-2 data-[invalid=true]:text-danger-label",
  {
    variants: {
      orientation: {
        vertical:
          "flex-col gap-1.5 *:w-full [&>.sr-only]:w-auto [&>[data-slot=field-label]:not(:has(>[data-slot=field]))]:w-fit",
        horizontal:
          "flex-row items-center has-[>[data-slot=field-content]]:not-has-[>[role=switch]]:items-start has-[>[role=switch]]:items-center *:data-[slot=field-label]:flex-auto has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
        responsive:
          "flex-col *:w-full [&>[data-slot=field-label]:not(:has(>[data-slot=field]))]:w-fit @md/field-group:flex-row @md/field-group:items-center @md/field-group:*:w-auto @md/field-group:has-[>[data-slot=field-content]]:not-has-[>[role=switch]]:items-start @md/field-group:has-[>[role=switch]]:items-center @md/field-group:*:data-[slot=field-label]:flex-auto [&>.sr-only]:w-auto @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      },
    },
    defaultVariants: {
      orientation: "vertical",
    },
  }
)

/** What a field's control is: the element its label names, or the first one. */
const FIELD_CONTROL =
  "input:not([type=hidden]):not([aria-hidden=true]),textarea,select,[contenteditable=true],[role=switch],[role=checkbox],[role=combobox],button:not([data-slot=field-undo],[data-slot=number-field-decrement],[data-slot=number-field-increment])"
/** On the control: the ids Field added to its `aria-describedby`. */
const DESCRIBED = "data-field-describes"
let noteSeq = 0

/**
 * Local edit: points the field's control at its error and hint
 * (`aria-describedby`), so a screen reader reads why with the field, in any
 * form (FormField's own note included). Runs after every render.
 */
function describeFieldControl(field: HTMLElement | null) {
  if (!field) return
  const own = (el: Element) => el.closest("[data-slot=field]") === field
  const notes = Array.from(
    field.querySelectorAll<HTMLElement>(
      "[data-slot=field-error],[data-slot=field-description]"
    )
  ).filter(own)
  const label = Array.from(
    field.querySelectorAll<HTMLLabelElement>("label[for]")
  ).find(own)
  const named = label?.htmlFor ? document.getElementById(label.htmlFor) : null
  const owned = named && field.contains(named) ? named : null
  const control =
    (owned &&
      (owned.matches(FIELD_CONTROL)
        ? owned
        : owned.querySelector<HTMLElement>(FIELD_CONTROL))) ??
    Array.from(field.querySelectorAll<HTMLElement>(FIELD_CONTROL)).find(own) ??
    (owned?.getAttribute("aria-hidden") === "true" ? null : owned)
  const extras = Array.from(
    field.querySelectorAll<HTMLElement>("[data-field-control]")
  ).filter(own)
  const targets = [...new Set([control, ...extras].filter(Boolean) as HTMLElement[])]
  if (!targets.length) return
  for (const note of notes) note.id ||= `field-note-${++noteSeq}`
  const ids = notes.map((note) => note.id)
  // What Field added before goes once its element is gone (an id another
  // owner reuses, as FormField's note line does, stays).
  for (const target of targets) {
    const added = (target.getAttribute(DESCRIBED) ?? "").split(/\s+/)
    const kept = (target.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(
        (token) =>
          token && (!added.includes(token) || document.getElementById(token))
      )
    const tokens = [...new Set([...kept, ...ids])]
    if (tokens.length) target.setAttribute("aria-describedby", tokens.join(" "))
    else target.removeAttribute("aria-describedby")
    if (ids.length) target.setAttribute(DESCRIBED, ids.join(" "))
    else target.removeAttribute(DESCRIBED)
  }
}

function Field({
  className,
  orientation = "vertical",
  ref,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof fieldVariants>) {
  const own = useRef<HTMLDivElement | null>(null)
  useIsomorphicLayoutEffect(() => describeFieldControl(own.current))
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      own.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <div
      ref={setRef}
      role="group"
      data-slot="field"
      data-orientation={orientation}
      className={cn(fieldVariants({ orientation }), className)}
      {...props}
    />
  )
}

function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-content"
      className={cn(
        "group/field-content flex flex-1 flex-col gap-0.5 leading-snug",
        className
      )}
      {...props}
    />
  )
}

// Local edit: `optional` says so beside the label; a required field says nothing.
function FieldLabel({
  className,
  optional,
  children,
  htmlFor,
  onPointerDownCapture,
  onClick,
  ...props
}: React.ComponentProps<typeof Label> & { optional?: boolean }) {
  // If a popup trigger linked via htmlFor is already open when the user presses
  // this label, Base UI's outside-press closes it on pointerdown; suppress the
  // native label -> control click forwarding so it stays closed instead of
  // closing and immediately reopening.
  const suppressReopenRef = useRef(false)

  return (
    <Label
      data-slot="field-label"
      htmlFor={htmlFor}
      onPointerDownCapture={(event) => {
        onPointerDownCapture?.(event)
        const target = htmlFor ? document.getElementById(htmlFor) : null
        suppressReopenRef.current = Boolean(
          target &&
            (target.getAttribute("aria-expanded") === "true" ||
              target.hasAttribute("data-popup-open"))
        )
      }}
      onClick={(event) => {
        if (suppressReopenRef.current) {
          suppressReopenRef.current = false
          event.preventDefault()
          return
        }
        onClick?.(event)
        if (!event.defaultPrevented && htmlFor) {
          const target = document.getElementById(htmlFor)
          if (target) {
            // Popup trigger buttons (DateField, SelectField, MultiSelect) are
            // named by aria-labelledby; clicking their label must not open the popup.
            if (
              target.matches("button") &&
              (target.hasAttribute("aria-haspopup") ||
                target.hasAttribute("aria-expanded"))
            ) {
              event.preventDefault()
              return
            }
            if (
              !target.matches("button,input,select,textarea,meter,output,progress")
            ) {
              target.querySelector<HTMLElement>(FIELD_CONTROL)?.focus()
            }
          }
        }
      }}
      className={cn(
        "group/field-label peer/field-label flex w-fit gap-2 leading-snug transition-[color,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[disabled=true]/field:opacity-50 has-data-checked:border-primary-edge has-[>[data-slot=field]]:rounded-lg has-[>[data-slot=field]]:border has-[>[data-slot=field]]:not-has-[:disabled,[data-disabled]]:hover:bg-hover has-[>[data-slot=field]]:has-[:focus-visible]:border-ring has-[>[data-slot=field]]:has-[:focus-visible]:ring-3 has-[>[data-slot=field]]:has-[:focus-visible]:ring-halo *:data-[slot=field]:p-2.5",
        "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col",
        optional && "items-baseline",
        className
      )}
      {...props}
    >
      {children}
      {optional ? (
        <span className="text-xs leading-none font-normal text-muted-foreground">
          optional
        </span>
      ) : null}
    </Label>
  )
}

function FieldTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-label"
      className={cn(
        "flex w-fit items-center gap-2 text-sm font-medium group-data-[disabled=true]/field:opacity-50",
        className
      )}
      {...props}
    />
  )
}

function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="field-description"
      className={cn(
        "text-left text-xs leading-normal font-normal text-muted-foreground group-has-data-horizontal/field:text-balance [[data-variant=legend]+&]:-mt-1.5",
        "last:mt-0 nth-last-2:-mt-1",
        className
      )}
      {...props}
    />
  )
}

function FieldSeparator({
  children,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="field-separator"
      data-content={!!children}
      className={cn(
        "relative -my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2",
        className
      )}
      {...props}
    >
      <Separator className="absolute inset-0 top-1/2" />
      {children && (
        <span
          className="relative mx-auto block w-fit bg-background px-2 text-muted-foreground in-data-[slot=card]:bg-card"
          data-slot="field-separator-content"
        >
          {children}
        </span>
      )}
    </div>
  )
}

function FieldError({
  className,
  children,
  errors,
  ...props
}: React.ComponentProps<"div"> & {
  errors?: Array<{ message?: string } | undefined>
}) {
  const content = useMemo(() => {
    if (children) {
      return children
    }

    if (!errors?.length) {
      return null
    }

    const uniqueErrors = [
      ...new Map(errors.map((error) => [error?.message, error])).values(),
    ]

    if (uniqueErrors?.length == 1) {
      return uniqueErrors[0]?.message
    }

    return (
      <ul className="ml-4 flex list-disc flex-col gap-1">
        {uniqueErrors.map(
          (error, index) =>
            error?.message && <li key={index}>{error.message}</li>
        )}
      </ul>
    )
  }, [children, errors])

  if (!content) {
    return null
  }

  return (
    <div
      role="alert"
      data-slot="field-error"
      className={cn(
        "flex items-start gap-1.5 text-xs leading-normal font-normal text-danger-label",
        className
      )}
      {...props}
    >
      {/* Local edit: the hint's size, since it takes the hint's place, and an icon. */}
      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">{content}</div>
    </div>
  )
}

export {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
}
