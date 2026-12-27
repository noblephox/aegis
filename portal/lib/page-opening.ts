/**
 * Tells the shell that a page is being opened: by a link, `router.push` or
 * `replace`, Back or Forward.
 *
 * next.config.ts names this file in `instrumentationClientInject`, so Next calls
 * `onRouterTransitionStart` for every one of them, inside the transition that
 * opens the page. `PageOpening` in the shell listens and draws the sign.
 */
/** Back and Forward are a "traverse". */
type Opening = "push" | "replace" | "traverse"
type Listener = (href: string, how: Opening) => void

const listeners = new Set<Listener>()

/** The title of the page that is open; not of the one left, which PageFrame
 *  still shows until the next one is there. */
export const PAGE_TITLE = "h1:not([data-slot=page-ghost] *)"

export function onPageOpening(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Next's hook: the name is Next's. */
export function onRouterTransitionStart(href: string, how: Opening): void {
  for (const listener of listeners) listener(href, how)
}
