import { Undo2Icon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { focusField } from "@/components/kit/form-bar"
import {
  FormFieldCheckScope,
  type FormState,
} from "@/components/kit/form-state"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Field,
  FieldContent,
  FieldControlLabelProvider,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/*
 * The one layout of every New, Edit and Settings page (docs: Create and edit):
 *
 *   <form ref={formRef} ...>
 *     <FormGrid
 *       left={<FormCard title="General">...</FormCard>}
 *       right={<FormCard title="Runtime">...</FormCard>}
 *     />
 *     <FormBar form={form}>...</FormBar>
 *   </form>
 *
 * What changed and what is wrong stand next to the field itself, so there is
 * no side card: the cards get the whole page.
 */

/**
 * A form's cards in two columns that fill the page, `--card-gap` apart (12px
 * desktop, 8px phone) like any block of cards. The caller says which cards go
 * left and which go right, so a card never moves as fields grow, and Tab goes
 * down the left column and then the right one. Splits into two columns at
 * `52rem` of `@container/form` (only when `right` is provided), stacking in
 * one column below `52rem` with the left cards first.
 *
 * Cards are as tall as their content; balance the two columns by what you put
 * in them. Anything wide (a code editor) is a card of its own.
 */
export function FormGrid({
  left,
  right,
  className,
}: {
  left: React.ReactNode
  right?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("@container/form min-w-0", className)}>
      {/* 52rem of form: a 1024px tablet in landscape (and any window from
          about 1024 with the rail) gets two columns, a 768px portrait one. */}
      <div
        data-slot="form-grid"
        className={cn(
          "grid min-w-0 grid-cols-1 items-start gap-(--card-gap)",
          right && "@min-[52rem]/form:grid-cols-2"
        )}
      >
        <div className="grid min-w-0 grid-cols-1 gap-(--card-gap)">{left}</div>
        {right ? (
          <div className="grid min-w-0 grid-cols-1 gap-(--card-gap)">{right}</div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * A form page still loading (`PageSkeleton variant="form"`'s children):
 * card-shaped `.surface` frames at the heights the real `FormCard`s will have,
 * with header and field-row skeletons inside, so nothing jumps as they arrive.
 *
 *   <PageSkeleton variant="form" back>
 *     <FormSkeleton left={["h-107", "h-26"]} right={["h-87"]} />
 *   </PageSkeleton>
 */
export function FormSkeleton({
  left,
  right,
}: {
  left: readonly string[]
  right: readonly string[]
}) {
  const cards = (heights: readonly string[]) =>
    heights.map((height, index) => {
      const match = /\bh-(\d+(?:\.\d+)?)\b/.exec(height)
      const px = match ? Number(match[1]) * 4 : 240
      const compact = px < 120
      return (
        <div
          key={index}
          data-slot="form-skeleton-card"
          className={cn(
            "surface flex flex-col gap-4 overflow-clip p-4",
            height
          )}
        >
          <Skeleton className="h-6 w-32 shrink-0" />
          {compact ? (
            <Skeleton className="h-5 w-48 shrink-0" />
          ) : (
            <Skeleton className="min-h-0 w-full flex-1" />
          )}
        </div>
      )
    })
  return (
    <FormGrid
      left={cards(left)}
      right={right.length ? cards(right) : undefined}
    />
  )
}

/** A card of fields in a FormGrid. */
export function FormCard({
  title,
  titleAs = "h2",
  children,
}: {
  title: string
  /** Heading level for the card title (default `"h2"`). */
  titleAs?: "h2" | "h3"
  children: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as={titleAs}>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <FieldGroup className="gap-4">{children}</FieldGroup>
      </CardContent>
    </Card>
  )
}

/**
 * Short fields side by side, while the card has room for both. `wide` for a
 * pair that needs more of it (a date with a time).
 */
export function FieldRow({
  wide = false,
  className,
  children,
}: {
  wide?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-slot="field-row"
      className={cn(
        "grid items-start gap-4 [--number-field-row-cap:15rem]",
        wide
          ? "grid-cols-[repeat(auto-fit,minmax(min(100%,13.25rem),1fr))]"
          : "grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))]",
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * The line under a field: what is wrong, else what it was before the edit
 * (with the way back), else its hint. One takes the other's place, so an edit
 * or a mistake moves nothing below a field that has a hint. An edited field
 * that is also wrong keeps its undo beside the error: that is when it helps.
 * `id` goes on the message itself (not the undo), for the control's
 * `aria-describedby`.
 */
export function FieldNote({
  id,
  error,
  was,
  onUndo,
  undoLabel,
  hint,
}: {
  id?: string
  error?: React.ReactNode
  was?: React.ReactNode
  onUndo?: () => void
  /** "Undo Timeout". */
  undoLabel?: string
  hint?: React.ReactNode
}) {
  const undo =
    was && onUndo ? (
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        data-slot="field-undo"
        aria-label={undoLabel ?? "Undo"}
        title={undoLabel ?? "Undo"}
        // Taller than its line, which it must not stretch; keep coarse touch-hit
        // top-flush so ::after extends downward instead of into the input above.
        className="relative -my-1 shrink-0 pointer-coarse:after:top-0 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:translate-y-0"
        onMouseDown={(event) => {
          // Keep the edited control focused until click fires so blur-time
          // validation cannot swap or shift the note row out from under the pointer.
          event.preventDefault()
        }}
        onClick={(event) => {
          // The button goes away with the change: revert first (clearing any
          // unblurred local control draft), then move the cursor to the field.
          const field = event.currentTarget.closest<HTMLElement>(
            "[data-slot=field]"
          )
          onUndo()
          focusField(field)
        }}
      >
        <Undo2Icon aria-hidden />
      </Button>
    ) : null
  if (error) {
    const message = (
      <FieldError
        id={id}
        key={typeof error === "string" ? error : "error"}
        className="min-w-0 animate-in duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
      >
        {error}
      </FieldError>
    )
    return undo ? (
      <div data-slot="field-error-row" className="flex min-w-0 items-start gap-1">
        {message}
        {undo}
      </div>
    ) : (
      message
    )
  }
  if (was)
    return (
      <div
        key={typeof was === "string" ? was : "was"}
        data-slot="field-was"
        className="flex min-w-0 animate-in items-center gap-1 text-xs leading-normal font-normal text-muted-foreground duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
      >
        <CutText
          id={id}
          text={typeof was === "string" ? was : undefined}
          className="min-w-0"
        >
          {was}
        </CutText>
        {undo}
      </div>
    )
  return hint ? <FieldDescription id={id}>{hint}</FieldDescription> : null
}

/** What a control under a FormField is: the element its id names, or the first focusable one inside it. */
const CONTROL =
  "input:not([type=hidden]):not([aria-hidden=true]),textarea,select,[contenteditable=true],[role=switch],[role=checkbox],[role=radio],[role=combobox],button:not([data-slot=field-undo],[data-slot=number-field-decrement],[data-slot=number-field-increment])"

/**
 * Points the field's control at its note line (`aria-describedby`), so a
 * screen reader reads the error, the old value or the hint with the field.
 * A ref, not an effect: it runs after every render, whatever the control.
 */
function describeControl(field: HTMLElement | null, id: string, noteId: string | null) {
  if (!field) return
  const ownField = (el: Element) => el.closest("[data-slot=field]") === field
  const named = field.querySelector<HTMLElement>(`[id="${id.replace(/["\\]/g, "\\$&")}"]`)
  const control =
    (named &&
      (named.matches(CONTROL)
        ? named
        : named.querySelector<HTMLElement>(CONTROL))) ??
    field.querySelector<HTMLElement>(CONTROL) ??
    (named?.getAttribute("aria-hidden") === "true" ? null : named)
  const extras = Array.from(
    field.querySelectorAll<HTMLElement>("[data-field-control]")
  ).filter(ownField)
  const targets = [...new Set([control, ...extras].filter(Boolean) as HTMLElement[])]
  if (!targets.length) return
  const own = `${id}-note`
  for (const target of targets) {
    const tokens = (target.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter((t) => t && t !== own)
    if (noteId) tokens.push(noteId)
    if (tokens.length) target.setAttribute("aria-describedby", tokens.join(" "))
    else target.removeAttribute("aria-describedby")
  }
}

/** What a FormField hands its control. */
export type FieldControl<V> = {
  id: string
  /** The label's id, for a control named by `labelledBy`. */
  labelId: string
  value: V
  onChange: (value: V) => void
  invalid: true | undefined
}

/**
 * One value of a form: its label, its control and the line under it
 * (`FieldNote`), all from the form's state.
 *
 *   <FormField form={form} name="timeoutMs" id="item-timeout">
 *     {({ id, value, onChange, invalid }) => (
 *       <NumberField id={id} value={value} onValueChange={onChange} invalid={invalid} />
 *     )}
 *   </FormField>
 *
 * - `optional`: says so beside the label. A required field says nothing.
 * - `layout="switch"`: label and line left, the control right.
 * - `hideLabel`: the card's title already says it (a card of one field); the
 *   control names itself.
 * - `was`: the line for an edited value that has no old value to show
 *   ("Edited"); `undo={false}` when the control has its own way back.
 */
export function FormField<T extends object, K extends keyof T & string>({
  form,
  name,
  id,
  hint,
  error: errorOverride,
  optional,
  layout = "stack",
  hideLabel = false,
  was,
  undo = true,
  reserveNote = false,
  children,
}: {
  form: FormState<T>
  name: K
  id: string
  hint?: React.ReactNode
  /** External control error (e.g. DateTimeField invalid time) shown in the note slot. */
  error?: string | null
  optional?: boolean
  layout?: "stack" | "switch"
  hideLabel?: boolean
  was?: string
  undo?: boolean
  /** Reserve vertical height for the note line even when empty (default `false`). */
  reserveNote?: boolean
  children: (field: FieldControl<T[K]>) => React.ReactNode
}) {
  const { label } = form.fields[name]
  const error = errorOverride ?? form.errors[name]
  const before = form.was(name)
  const labelId = `${id}-label`
  const labelNode = hideLabel ? null : (
    <FieldLabel id={labelId} htmlFor={id} optional={optional}>
      {label}
    </FieldLabel>
  )
  const noteId = `${id}-note`
  const wasLine = before === null ? null : (was ?? `Was ${before}`)
  const hasNote = Boolean(error || wasLine || hint)
  const showNote = hasNote || reserveNote
  const describe = (field: HTMLDivElement | null) =>
    describeControl(field, id, hasNote ? noteId : null)
  const note = showNote ? (
    <FieldNote
      id={noteId}
      error={error}
      was={wasLine}
      onUndo={undo ? () => form.undo(name) : undefined}
      undoLabel={`Undo ${label}`}
      hint={hint}
    />
  ) : null
  const controlBody = (
    <FormFieldCheckScope
      key={form.resetSeq}
      registerCheck={form.registerCheck}
      registerReset={form.registerReset}
      setControlError={form.setControlError}
      setControlDirty={form.setControlDirty}
      error={errorOverride}
      name={name}
    >
      {children({
        id,
        labelId,
        value: form.draft[name],
        onChange: (value) => form.set(name, value),
        invalid: error ? true : undefined,
      })}
    </FormFieldCheckScope>
  )
  const control = hideLabel ? (
    controlBody
  ) : (
    <FieldControlLabelProvider htmlFor={id} labelId={labelId}>
      {controlBody}
    </FieldControlLabelProvider>
  )
  return layout === "switch" ? (
    <Field
      ref={describe}
      data-name={name}
      data-invalid={error ? true : undefined}
      orientation="horizontal"
      className="items-start has-[>[role=switch]]:items-start [&>[role=switch]]:mt-0"
    >
      <FieldContent>
        {labelNode}
        {showNote ? (
          <div data-slot="field-note" className="min-h-[1.125rem]">
            {note}
          </div>
        ) : null}
      </FieldContent>
      {control}
    </Field>
  ) : (
    <Field ref={describe} data-name={name} data-invalid={error ? true : undefined}>
      {labelNode}
      {control}
      {showNote ? (
        <div data-slot="field-note" className="min-h-[1.125rem]">
          {note}
        </div>
      ) : null}
    </Field>
  )
}
