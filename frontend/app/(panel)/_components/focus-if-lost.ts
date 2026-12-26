/**
 * After an action whose button is gone (Revoke, Disable): the focus goes to
 * the first of `ids` that is there, and only when nothing else has it.
 */
export function focusIfLost(...ids: string[]) {
  setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    firstOf(...ids)?.focus({ preventScroll: true });
  }, 0);
}

export function firstOf(...ids: string[]): HTMLElement | null {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) return el;
  }
  return null;
}
