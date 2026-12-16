"use client"

import { toast } from "@/components/ui/toast"

/**
 * A toast with an Undo button (§5 Menus, §6.5: "An Undo toast appears after
 * every delete"; after a save: "Saved 3 changes · 12 records affected").
 * Returns the toast id (`toast.close(id)` to drop it early).
 *
 *   toastUndo({ title: "Invoice 2041 archived", onUndo: () => restore(id) })
 *   (restore that record, not "undo last": the toast outlives later edits)
 *   toastUndo({ title: "Saved 3 changes", description: "12 records affected",
 *     onUndo: () => api.revert(batchId), type: "success" })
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
  onUndo: () => void | Promise<void>
  undoLabel?: string
  type?: "success" | "info" | "warning"
  timeout?: number
}): string {
  let id = ""
  // The button stays clickable while the toast animates out: a second
  // click must not restore twice.
  let undone = false
  id = toast.add({
    title,
    description,
    type,
    timeout,
    actionProps: {
      children: undoLabel,
      onClick: () => {
        if (undone) return
        undone = true
        toast.close(id)
        // A failed undo must not pass for a done one: an onUndo that
        // rejects (rather than reporting its own error) gets an error toast.
        Promise.resolve()
          .then(onUndo)
          .catch(() => {
            toast.add({
              title: "Couldn’t undo",
              description: "Nothing was restored. Try the action again.",
              type: "error",
            })
          })
      },
    },
  })
  return id
}
