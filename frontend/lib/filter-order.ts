/**
 * Keeps a `FilterBar`'s Reset at the right end of the first row: the pills
 * that fit beside it stay on row 1 (CSS `order` 0), Reset follows (1), the
 * rest wrap below it (2). With everything on one row, nothing is reordered.
 *
 * It is used twice: by the component (on every resize), and by the first-paint
 * script below, which runs before React does. So it must stand alone: no
 * imports, no module-level names, nothing but the DOM.
 *
 * Without the script, a server-rendered bar first paints Reset wherever the
 * row happens to wrap (row 2 once the pills fill row 1) and React moves it up
 * after hydration: a visible jump on every load with enough filters set.
 */
export function orderFilterBar(bar: HTMLElement, active: boolean): void {
  const slot = bar.querySelector<HTMLElement>(
    ':scope > [data-slot="filter-reset-slot"]'
  )
  const items: HTMLElement[] = []
  for (let i = 0; i < bar.children.length; i++) {
    const child = bar.children[i] as HTMLElement
    const kind = child.getAttribute("data-slot")
    if (kind === "filter-reset-slot" || kind === "filter-sheet-trigger")
      continue
    if (kind === "filter-pills") {
      for (let j = 0; j < child.children.length; j++)
        items.push(child.children[j] as HTMLElement)
      continue
    }
    items.push(child)
  }
  const set = (el: HTMLElement, order: string) => {
    if (el.style.order !== order) el.style.order = order
  }
  const clear = () => {
    for (let i = 0; i < items.length; i++) set(items[i], "")
    if (slot) set(slot, "")
  }
  const style = getComputedStyle(bar)
  // Sub-pixel widths: measure with rects, never offsetWidth. Rounded widths
  // add up wrong over a row of pills and let Reset slip to row 2.
  const width =
    bar.getBoundingClientRect().width -
    (parseFloat(style.paddingLeft) || 0) -
    (parseFloat(style.paddingRight) || 0) -
    (parseFloat(style.borderLeftWidth) || 0) -
    (parseFloat(style.borderRightWidth) || 0)
  // Reset is hidden below sm and on short touch screens (its slot is
  // `display: none` there): the pills are in the sheet instead.
  if (
    !active ||
    !slot ||
    width <= 0 ||
    getComputedStyle(slot).display === "none"
  ) {
    clear()
    return
  }
  const gap = parseFloat(style.columnGap) || 8
  const resetWidth = slot.getBoundingClientRect().width || 80
  const budget = width - resetWidth - gap
  const visible: { el: HTMLElement; width: number }[] = []
  for (let i = 0; i < items.length; i++) {
    const w = items[i].getBoundingClientRect().width
    if (w > 0) visible.push({ el: items[i], width: w })
  }
  let used = 0
  let row1 = 0
  for (let i = 0; i < visible.length; i++) {
    const next = row1 === 0 ? visible[i].width : used + gap + visible[i].width
    // A hundredth of a pixel of slack for float error, no more.
    if (next > budget + 0.01) break
    used = next
    row1 += 1
  }
  if (row1 === 0 || row1 >= visible.length) {
    clear()
    return
  }
  for (let i = 0; i < items.length; i++) set(items[i], "")
  for (let i = 0; i < visible.length; i++)
    set(visible[i].el, i < row1 ? "0" : "2")
  set(slot, "1")
}

/**
 * Runs in the page before React: orders every server-rendered `FilterBar` in
 * the frame it is first painted. It sets only the `order` styles the
 * component sets once it has measured; the elements it orders carry
 * `suppressHydrationWarning`, and the component takes over after hydration.
 */
function orderFilterBarsBeforePaint(order: typeof orderFilterBar) {
  // Each bar once: measuring forces a layout, and this runs while React is
  // hydrating. After the first pass the component keeps the order.
  const done = new WeakSet<HTMLElement>()
  let loaded = false
  const pass = () => {
    let waiting = 0
    const bars = document.querySelectorAll<HTMLElement>(
      '[data-slot="filter-bar"]'
    )
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]
      if (done.has(bar)) continue
      // Not complete yet (Reset's slot comes after the pills), still in
      // React's hidden streaming holder, or the stylesheet is not in.
      if (
        !bar.querySelector(':scope > [data-slot="filter-reset-slot"]') ||
        !bar.getBoundingClientRect().width ||
        getComputedStyle(bar).display !== "flex"
      ) {
        waiting += 1
        continue
      }
      order(bar, true)
      done.add(bar)
    }
    // React can reveal a streamed boundary after the page's load event (it
    // batches reveals, and later still on a busy machine): keep watching
    // until no bar is left waiting.
    if (loaded && waiting === 0) watcher.disconnect()
  }
  // Every DOM change: the parser adding the bar, and React revealing a
  // streamed part of the page. Mutation callbacks run before the next paint.
  const watcher = new MutationObserver(pass)
  watcher.observe(document.documentElement, { childList: true, subtree: true })
  pass()
  window.addEventListener("load", () => {
    loaded = true
    pass()
  })
}

/** The inline script for the root layout (give it the request's CSP nonce). */
export function filterOrderBeforePaintScript(): string {
  return `(${orderFilterBarsBeforePaint.toString()})(${orderFilterBar.toString()})`
}
