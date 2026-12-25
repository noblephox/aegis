"use client"

import { toast } from "@/components/ui/toast"
import { ApiError, errorReason } from "@/lib/api"
import { withMinDuration } from "@/lib/min-duration"

/**
 * "Deleted orders-sync" → "orders-sync": what an undo brings back. Not from
 * "Deleted 2 of 3 items": it brings back two, not "2 of 3".
 */
const TAKEN_AWAY =
  /^(?:deleted|removed|archived|revoked)\s+(?!\p{Nd}[\p{Nd}\p{P}\p{Zs}]* of )(.+)$/iu

/**
 * A toast with an Undo button (§5 Menus, §6.5: "An Undo toast appears after
 * every delete"; after a save: "Saved 3 changes · 12 records affected").
 * Returns the toast id (`toast.close(id)` to drop it early).
 *
 *   toastUndo({ title: "Archived invoice 2041", onUndo: () => restore(id) })
 *   (restore that record, not "undo last": the toast outlives later edits)
 *   toastUndo({ title: "Saved 3 changes", description: "12 records affected",
 *     onUndo: () => api.revert(batchId), type: "success" })
 *
 * The same toast then says what the undo does, so `onUndo` raises none of its
 * own: "Restoring invoice 2041..." while its promise runs, "Restored invoice
 * 2041" when it is done, and the reason with "Try again" when it is rejected.
 * An undo that brought back only some resolves to what the toast shall say,
 * "Restored 2 of 3 items" and why, also with "Try again" (for the rest).
 * After another verb than deleted, removed, archived or revoked: "Undoing...",
 * "Undone".
 */
export function toastUndo({
  title,
  description,
  onUndo,
  undoLabel = "Undo",
  type,
  timeout = 6000,
}: {
  title: string
  description?: string
  onUndo: () => void | Promise<void | { title: string; description?: string }>
  undoLabel?: string
  type?: "success" | "info" | "warning"
  timeout?: number
}): string {
  const what = TAKEN_AWAY.exec(title)?.[1]
  let id = ""
  let closed = false
  // The button stays clickable while the toast changes: a second click must
  // not restore twice.
  let running = false

  const undo = async () => {
    if (running) return
    running = true
    // Closed meanwhile: a failed undo must not pass for a done one.
    const tell = (failed: Parameters<typeof toast.add>[0]) => {
      running = false
      if (closed) {
        closed = false
        id = toast.add({ ...failed, onClose })
      } else toast.update(id, failed)
    }
    const again = { children: "Try again", onClick }
    try {
      const result = onUndo()
      if (result) {
        // The button is about to go: a keyboard's focus on it stays in the toast.
        document.activeElement
          ?.closest<HTMLElement>("[data-slot=toast-action]:focus-visible")
          ?.closest<HTMLElement>("[data-slot=toast]")
          ?.focus()
        toast.update(id, {
          title: what ? `Restoring ${what}...` : "Undoing...",
          description: undefined,
          type: "loading",
          actionProps: undefined,
        })
        const partly = await withMinDuration(() => result)
        if (partly) {
          tell({ ...partly, type: "warning", actionProps: again, timeout })
          return
        }
      }
      toast.update(id, {
        title: what ? `Restored ${what}` : "Undone",
        description: undefined,
        type: "success",
        actionProps: undefined,
        timeout,
      })
    } catch (error) {
      const unknown = error instanceof ApiError && error.outcomeUnknown
      tell({
        title: what ? `Could not restore ${what}` : "Could not undo",
        description: errorReason(error, "Nothing was restored."),
        type: "error",
        actionProps: unknown ? undefined : again,
        timeout,
      })
    }
  }
  const onClick = () => void undo()
  const onClose = () => {
    closed = true
  }

  id = toast.add({
    title,
    description,
    type,
    timeout,
    actionProps: { children: undoLabel, onClick },
    onClose,
  })
  return id
}
