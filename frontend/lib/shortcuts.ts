/**
 * The panel's global keys, in one place so they can't fight:
 *
 * | key          | does                                       | owner                       |
 * | ------------ | ------------------------------------------ | --------------------------- |
 * | `/`          | focus the page's search box                | SearchInput                 |
 * | `/`          | open the palette (page has no search box)  | CommandPalette              |
 * | `d`          | flip light / dark                          | ThemeProvider (ThemeHotkey) |
 * | ⌘B / Ctrl+B  | fold the sidebar                           | ui/sidebar                  |
 * | ⌘K / Ctrl+K  | open / close the palette                   | CommandPalette              |
 * | ⌘S / Ctrl+S  | save the page's form                       | FormBar                     |
 *
 * Single keys (`/`, `d`) never fire while the reader is typing or inside a
 * widget that uses letters for typeahead (`isTypingTarget`). Chords with ⌘
 * or Ctrl work everywhere, inputs included, as they do in every editor.
 */

/**
 * Runs inline in the root layout (with the CSP nonce): off a Mac it marks the
 * page `data-mod-key="ctrl"`, so a key hint says Ctrl from the first paint.
 * Such a hint holds both words and CSS shows one (kit/command-palette.tsx).
 */
export const MOD_KEY_SCRIPT =
  "(function(){try{if(!/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent)){document.documentElement.dataset.modKey='ctrl'}}catch(e){}})()"

/** The same once the page runs, for when <html> was drawn again. */
export function markModKey() {
  if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    document.documentElement.dataset.modKey = "ctrl"
}

/** Typing into a field, or in a widget whose letters are typeahead. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement))
    return false
  if (
    target.closest(
      "[role=menu],[role=listbox],[role=slider],[role=combobox],[role=dialog],[role=alertdialog]"
    )
  )
    return true
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

type KeyLike = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>

/** ⌘K on a Mac, Ctrl+K elsewhere (either is accepted on both). */
export function isPaletteShortcut(event: KeyLike): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "k"
  )
}

/** A bare key with no modifiers (Shift allowed only where it makes the key). */
export function isBareKey(event: KeyLike, key: string): boolean {
  return (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.key.toLowerCase() === key
  )
}

/**
 * Modal layers that global shortcuts (`⌘K`, `/`, `⌘B`, `⌘S`) must never act
 * behind or stack a second modal over: Dialogs, AlertDialogs (ConfirmDialog,
 * LeaveGuardDialog), Sheets (including the mobile sidebar Sheet), and modal
 * Drawers.
 */
const MODAL_OVERLAY_SELECTOR = [
  '[data-slot="dialog-content"][data-open]',
  '[data-slot="alert-dialog-content"][data-open]',
  '[data-slot="sheet-content"][data-open]',
  '[data-slot="drawer-viewport"][data-modal="true"] [data-slot="drawer-popup"][data-open]',
  '[role="alertdialog"]:not([data-slot="toast"])',
].join(",")

export function hasOpenModalOverlay(exclude?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false
  for (const el of document.querySelectorAll<HTMLElement>(
    MODAL_OVERLAY_SELECTOR
  )) {
    if (exclude && (el === exclude || exclude.contains(el))) continue
    if (
      el.closest(
        "[data-closed], [data-ending-style], [hidden], [aria-hidden='true']"
      )
    ) {
      continue
    }
    return true
  }
  return false
}

export type ShellOverlayDismissReason =
  | "route"
  | "guard"
  | "palette"
  | "sidebar"
  | "save"

const SHELL_OVERLAY_DISMISS_EVENT = "ashy:dismiss-shell-overlays"

const NON_MODAL_POPUP_SELECTOR = [
  '[data-slot="popover-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="select-content"]',
  '[data-slot="combobox-content"]',
].join(",")

/**
 * Inspects whether `active` (default `document.activeElement`) is inside an
 * open non-modal popup that is about to be dismissed by a shell overlay (⌘K
 * palette or mobile ⌘B sidebar) and returns its trigger element if found so
 * focus can return cleanly to the trigger instead of dropping to `<body>`.
 */
export function resolveOpenPopupReturnFocus(
  active: Element | null = typeof document !== "undefined"
    ? document.activeElement
    : null
): { insidePopup: boolean; trigger: HTMLElement | null } {
  if (typeof document === "undefined" || !(active instanceof HTMLElement)) {
    return { insidePopup: false, trigger: null }
  }
  const popup = active.closest<HTMLElement>(NON_MODAL_POPUP_SELECTOR)
  if (!popup) return { insidePopup: false, trigger: null }
  const controlledBy = popup.id
    ? document.querySelector<HTMLElement>(
        `[aria-controls="${CSS.escape(popup.id)}"]`
      )
    : null
  const trigger =
    (controlledBy && !popup.contains(controlledBy) ? controlledBy : null) ??
    document.querySelector<HTMLElement>(
      '[data-slot="shell-actions"] [aria-expanded="true"]'
    ) ??
    document.querySelector<HTMLElement>(
      '[aria-expanded="true"][data-popup-open]'
    ) ??
    document.querySelector<HTMLElement>(
      '[data-slot="select-trigger"][aria-expanded="true"],[data-slot="popover-trigger"][aria-expanded="true"],[data-slot="dropdown-menu-trigger"][aria-expanded="true"]'
    )
  return { insidePopup: true, trigger }
}

const OPEN_TOOLTIP_SELECTOR =
  '[data-slot="tooltip-content"][data-open]:not([data-ending-style]):not([data-closed])'

/**
 * When a Tooltip is open above another overlay, let the topmost Tooltip
 * consume the first Escape press instead of closing both layers at once.
 */
export function deferEscapeToTooltip(
  nextOpen: boolean,
  eventDetails: {
    reason: string
    cancel: () => void
    allowPropagation: () => void
  }
): boolean {
  if (
    !nextOpen &&
    eventDetails.reason === "escape-key" &&
    typeof document !== "undefined" &&
    document.querySelector(OPEN_TOOLTIP_SELECTOR)
  ) {
    eventDetails.cancel()
    eventDetails.allowPropagation()
    return true
  }
  return false
}

/** Closes persistent shell overlays (mobile sidebar Sheet, CommandPalette) and open non-modal popups. */
export function dismissShellOverlays(reason: ShellOverlayDismissReason): void {
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent<ShellOverlayDismissReason>(SHELL_OVERLAY_DISMISS_EVENT, {
      detail: reason,
    })
  )
}

/** Subscribe a shell overlay or non-modal popup to close on route change, LeaveGuard interception, or palette open. */
export function onDismissShellOverlays(
  listener: (reason: ShellOverlayDismissReason) => void
): () => void {
  if (typeof window === "undefined") return () => {}
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<ShellOverlayDismissReason>).detail
    listener(detail ?? "route")
  }
  window.addEventListener(SHELL_OVERLAY_DISMISS_EVENT, handler)
  return () => window.removeEventListener(SHELL_OVERLAY_DISMISS_EVENT, handler)
}
