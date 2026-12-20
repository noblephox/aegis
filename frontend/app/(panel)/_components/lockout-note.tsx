import { TriangleAlertIcon } from "lucide-react";

/**
 * The self-lockout warning inside a confirm dialog: what the change does
 * first, then why it ends the operator's own access (`lib/lockout.ts`).
 */
export function LockoutNote({
  children,
  reasons,
}: {
  /** What the action does, as the dialog would say anyway. */
  children?: React.ReactNode;
  reasons: readonly string[];
}) {
  return (
    <span className="grid gap-3">
      {children ? <span>{children}</span> : null}
      {reasons.length > 0 ? (
        <span
          role="note"
          className="grid gap-1.5 rounded-lg border border-danger-edge bg-danger-bg px-3 py-2.5 text-danger-fg"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
            This locks you out of the panel
          </span>
          <span className="grid gap-1">
            {reasons.map((reason) => (
              <span key={reason}>{reason}</span>
            ))}
          </span>
          <span className="text-xs">
            Only <code className="font-mono">sudo aegis</code> on the server can
            undo it.
          </span>
        </span>
      ) : null}
    </span>
  );
}
