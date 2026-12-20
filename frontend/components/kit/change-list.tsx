import { isNumericValue } from "@/lib/format"
import { cn } from "@/lib/utils"

export type Change = {
  label: string
  from: string
  to: string
  /** Identifier, code or hash diff: set in mono and never translated. */
  mono?: boolean
}

/**
 * What a save would change, old value struck through → new one: the body of a
 * confirm that asks first ("Save 2 changes?"). On the page itself each field
 * says what it was (`FormField`).
 */
export function ChangeList({ changes }: { changes: readonly Change[] }) {
  return (
    <dl data-slot="change-list" className="grid gap-2.5">
      {changes.map((change) => (
        <div key={change.label} className="grid gap-1">
          <dt className="min-w-0 text-xs leading-4 break-words text-muted-foreground">
            {change.label}
          </dt>
          <dd
            translate={change.mono ? "no" : undefined}
            className={cn(
              "min-w-0 break-words",
              change.mono ? "font-mono text-xs leading-5" : "text-sm leading-5"
            )}
          >
            <span
              className={cn(
                "text-muted-foreground line-through",
                isNumericValue(change.from) && "tabular-nums"
              )}
            >
              {change.from}
            </span>{" "}
            <span aria-hidden>→</span>{" "}
            <span
              className={cn(
                "font-medium text-foreground",
                isNumericValue(change.to) && "tabular-nums"
              )}
            >
              {change.to}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  )
}
