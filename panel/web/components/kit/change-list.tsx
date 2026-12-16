export type Change = { label: string; from: string; to: string }

/**
 * What a save would change, old value struck through → new one: the body of a
 * confirm that asks first ("Save 2 changes?"). On the page itself each field
 * says what it was (`FormField`).
 */
export function ChangeList({ changes }: { changes: readonly Change[] }) {
  return (
    <dl className="grid gap-2.5">
      {changes.map((change) => (
        <div key={change.label} className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">{change.label}</dt>
          <dd className="min-w-0 font-mono text-xs break-words">
            <span className="text-muted-foreground line-through">
              {change.from}
            </span>{" "}
            <span aria-hidden>→</span>{" "}
            <span className="font-medium text-foreground">{change.to}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}
