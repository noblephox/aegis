import { Undo2Icon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { focusField } from "@/components/kit/form-bar"
import {
  FormFieldCheckScope,
  type FormState,
} from "@/components/kit/form-state"
import { COLUMN } from "@/components/kit/layout"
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
import { inSentence } from "@/lib/format"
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
 * Both columns end on one line: the last card of the shorter one takes the room
 * that is left. Balance them by what you put in them, so that room stays small.
 * Anything wide (a code editor) is a card of its own.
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
          "grid min-w-0 grid-cols-1 gap-(--card-gap)",
          right && "@min-[52rem]/form:grid-cols-2"
        )}
      >
        <div className={COLUMN}>{left}</div>
        {right ? <div className={COLUMN}>{right}</div> : null}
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
            "surface flex flex-col gap-4 overflow-clip p-(--surface-pad)",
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

/** The height of a control still loading: it follows the screen and the pointer as the real one does. */
const SKELETON_CONTROL = {
  input: "h-8 max-sm:h-10 pointer-coarse:h-10",
  /** A SecretField with its Rotate button, which drops under it on a phone. */
  secret: "h-8 max-sm:h-22 sm:pointer-coarse:h-10",
  /** A Textarea of three rows. */
  textarea: "h-19.5 max-sm:h-22.5 pointer-coarse:h-22.5",
}

/**
 * The room of one field in a `FormCardSkeleton`: the real `Field`, label and hint,
 * with a blank in place of the control (`children` for one that is none of
 * these). It is never seen, focused or read out.
 */
export function SkeletonField({
  label,
  hint,
  control = "input",
  children,
}: {
  /** Left out where the field hides its label (`hideLabel`). */
  label?: string
  hint?: string
  control?: "input" | "secret" | "textarea" | "switch"
  children?: React.ReactNode
}) {
  const text = label ? <FieldLabel>{label}</FieldLabel> : null
  const note = hint ? (
    <div data-slot="field-note" className="min-h-[1.125rem]">
      <FieldDescription>{hint}</FieldDescription>
    </div>
  ) : null
  if (control === "switch")
    return (
      <Field orientation="horizontal" className="items-start">
        <div className="mr-1 h-5 w-9 shrink-0" />
        <FieldContent>
          {text}
          {note}
        </FieldContent>
      </Field>
    )
  return (
    <Field>
      {text}
      {children ?? <div className={SKELETON_CONTROL[control]} />}
      {note}
    </Field>
  )
}

/**
 * A `FormCard` still loading: a bar for its title and one calm block, in the
 * page's own `FormGrid`. Its fields are the page's own too (`SkeletonField`s in
 * `FieldRow`s), unseen: they make it as high as the real card at any width, with
 * a mouse or a finger. Nothing in it can be focused, filled in or read out.
 *
 *   <PageSkeleton variant="form" back>
 *     <FormGrid
 *       left={
 *         <FormCardSkeleton>
 *           <SkeletonField label="Name" hint="Lowercase letters and dashes" />
 *           <FieldRow>
 *             <SkeletonField label="Owner" />
 *             <SkeletonField label="Status" />
 *           </FieldRow>
 *         </FormCardSkeleton>
 *       }
 *     />
 *   </PageSkeleton>
 */
export function FormCardSkeleton({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-slot="form-skeleton-card"
      aria-hidden="true"
      inert
      // A grid, so the card fills it where the column is stretched.
      className="grid min-w-0 grid-cols-1"
    >
      <Card>
        <CardHeader>
          <CardTitle as="div">
            <span className="relative block w-32">
              <span className="invisible">{"\u00a0"}</span>
              <Skeleton className="absolute inset-0" />
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="relative">
            <FieldGroup className="invisible gap-4">{children}</FieldGroup>
            <Skeleton className="absolute inset-0" />
          </div>
        </CardContent>
      </Card>
    </div>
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
 * Short fields side by side, while the card has room for both. Each fills its
 * column (`--field-w`), a number or a date too, so the card has one right edge.
 * `wide` for a pair that needs more room (a date with a time).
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
        "grid items-start gap-4 *:[--field-w:100%]",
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
  said,
  onUndo,
  undoLabel,
  hint,
}: {
  id?: string
  error?: React.ReactNode
  was?: React.ReactNode
  /** What the control made of the last text ("At most 60,000"), before the old value. */
  said?: string | null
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
        className="min-w-0 animate-in duration-150 ease-out fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
      >
        {error}
      </FieldError>
    )
    return undo ? (
      <div
        // One place for both lines: the undo keeps the focus as they swap.
        key="line"
        data-slot="field-error-row"
        className="flex min-w-0 items-start gap-1"
      >
        {message}
        {undo}
      </div>
    ) : (
      message
    )
  }
  // "At most 60,000; was 1,500 ms"
  const line =
    typeof was === "string"
      ? said
        ? `${said}; ${inSentence(was)}`
        : was
      : undefined
  if (was)
    return (
      <div
        key="line"
        data-slot="field-was"
        className="flex min-w-0 animate-in items-center gap-1 text-xs leading-normal font-normal text-muted-foreground duration-150 ease-out fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
      >
        <CutText
          key="was"
          id={id}
          text={line}
          className="min-w-0"
        >
          {line ?? was}
        </CutText>
        {undo}
      </div>
    )
  const below = said ?? hint
  return below ? <FieldDescription id={id}>{below}</FieldDescription> : null
}

/** What a control under a FormField is: the element its id names, or the first focusable one inside it. */
const CONTROL =
  "input:not([type=hidden]):not([aria-hidden=true]),textarea,select,[contenteditable=true],[role=switch],[role=checkbox],[role=radio],[role=combobox],button:not([data-slot=field-undo],[data-slot=number-field-decrement],[data-slot=number-field-increment])"

/** What `describeControl` marked itself; a control's own mark is not its to remove. */
const marked = new WeakSet<Element>()

/**
 * Points the field's control at its note line (`aria-describedby`), so a
 * screen reader reads the error, the old value or the hint with the field, and
 * marks it while the field is wrong (`aria-invalid`), unless something in the
 * field is marked already (a date-and-time field marks only its wrong half).
 * A ref, not an effect: it runs after every render, whatever the control.
 */
function describeControl(
  field: HTMLElement | null,
  id: string,
  noteId: string | null,
  invalid: boolean
) {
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

  const wrong = "[aria-invalid=true]"
  for (const el of field.querySelectorAll(wrong))
    if (marked.delete(el)) el.removeAttribute("aria-invalid")
  if (!invalid || field.querySelector(wrong)) return
  for (const target of targets) {
    // A radio group is wrong as a whole, not in its first option.
    const radios = target.matches("[role=radio]")
      ? target.closest("[role=radiogroup]")?.querySelectorAll("[role=radio]")
      : null
    for (const el of radios ?? [target]) {
      el.setAttribute("aria-invalid", "true")
      marked.add(el)
    }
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
 * - `layout="switch"`: the switch, then its label with the line under it.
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
  const said = form.said[name]
  const before = form.was(name)
  const labelId = `${id}-label`
  const labelNode = hideLabel ? null : (
    <FieldLabel id={labelId} htmlFor={id} optional={optional}>
      {label}
    </FieldLabel>
  )
  const noteId = `${id}-note`
  const wasLine = before === null ? null : (was ?? `Was ${before}`)
  const hasNote = Boolean(error || said || wasLine || hint)
  const showNote = hasNote || reserveNote
  const describe = (field: HTMLDivElement | null) =>
    describeControl(field, id, hasNote ? noteId : null, Boolean(error))
  const note = showNote ? (
    <FieldNote
      id={noteId}
      error={said?.refused ? said.text : error}
      said={said?.text}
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
      setControlSaid={form.setControlSaid}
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
      {control}
      <FieldContent>
        {labelNode}
        {showNote ? (
          <div data-slot="field-note" className="min-h-[1.125rem]">
            {note}
          </div>
        ) : null}
      </FieldContent>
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
