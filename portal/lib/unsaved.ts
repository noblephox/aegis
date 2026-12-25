/**
 * Whether something typed on this page would be lost by leaving it now. The
 * leave guards (components/kit/leave-guard.tsx) hold it while a form or a
 * dialog has changes; whoever takes the page away from code asks first.
 */
const holders = new Set<symbol>()

export function holdUnsaved(id: symbol): () => void {
  holders.add(id)
  return () => {
    holders.delete(id)
  }
}

export const hasUnsaved = () => holders.size > 0
