import { useLayoutEffect, useRef, type RefObject } from "react";

import { DURATION } from "@/lib/motion";

/** Left free above and below the card, as between two cards. */
const GAP = 12;

/**
 * How far to scroll so that a card that grew or shrank is in view, all of it.
 * One higher than the view shows its end when it `grew`, as the new row is
 * there, and stays where it is when it shrank.
 */
export function scrollToShow(
  card: { top: number; bottom: number },
  view: { top: number; bottom: number },
  grew: boolean,
): number {
  const over = view.top + GAP - card.top;
  const under = card.bottom - (view.bottom - GAP);
  const fits = card.bottom - card.top <= view.bottom - view.top - 2 * GAP;
  if (fits && over > 0) return -over;
  return under > 0 && (fits || grew) ? under : 0;
}

/**
 * Keeps a card whose rows come and go in view. Call the returned function right
 * before the change; the page then glides to its new place once it is drawn.
 */
export function useKeepInView(ref: RefObject<HTMLElement | null>): () => void {
  const before = useRef<{ y: number; height: number } | null>(null);
  const stop = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (was && ref.current) stop.current = glide(ref.current, was);
  });
  useLayoutEffect(() => () => stop.current?.(), []);

  return () => {
    stop.current?.();
    const card = ref.current;
    const scroller = card && scrollerOf(card);
    if (scroller)
      before.current = { y: scroller.scrollTop, height: card.offsetHeight };
  };
}

/**
 * Scrolls by itself, frame by frame: a smooth scroll of the browser's ends half
 * way when the page changes under it, as it does here (the focus moves, the save
 * bar gets higher on a phone). So the place to go to is looked up every time.
 * Returns what ends it early; the reader scrolling does too.
 */
function glide(card: HTMLElement, was: { y: number; height: number }) {
  const scroller = scrollerOf(card);
  if (!scroller) return null;
  const page = scroller;
  const grew = card.offsetHeight > was.height;
  const time = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : DURATION.fold;
  // A shorter page has already cut the scroll. The height that went is kept
  // until the page has glided off it.
  const held = Math.max(
    0,
    Math.ceil(was.y - (page.scrollHeight - page.clientHeight)),
  );
  if (held) card.style.setProperty("margin-bottom", `${held}px`);
  page.style.setProperty("overflow-anchor", "none");
  page.scrollTop = was.y;
  let at = page.scrollTop;

  function goal() {
    const { top, bottom } = card.getBoundingClientRect();
    const view = page.getBoundingClientRect().top;
    const moved = was.y - page.scrollTop;
    const by = scrollToShow(
      { top: top - moved, bottom: bottom - moved },
      { top: view, bottom: view + page.clientHeight },
      grew,
    );
    const most = page.scrollHeight - page.clientHeight - held;
    return Math.max(0, Math.min(was.y + by, most));
  }

  let gone = 0;
  let last = 0;
  let frame = requestAnimationFrame(step);
  function step(now: number) {
    if (Math.abs(page.scrollTop - at) > 1) return end();
    // A frame that took long (the new row is drawn) must not eat the glide.
    gone += last ? Math.min(now - last, 32) : 0;
    last = now;
    const done = time ? Math.min(1, gone / time) : 1;
    page.scrollTop = was.y + (goal() - was.y) * (1 - (1 - done) ** 3);
    at = page.scrollTop;
    if (done < 1) frame = requestAnimationFrame(step);
    else end();
  }
  function end() {
    cancelAnimationFrame(frame);
    card.style.removeProperty("margin-bottom");
    page.style.removeProperty("overflow-anchor");
  }
  return end;
}

/** What scrolls the card: the page area of the shell. */
const scrollerOf = (el: Element) =>
  el.closest<HTMLElement>('[data-slot="main-scroll"]');
