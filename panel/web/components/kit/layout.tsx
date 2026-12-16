import { cn } from "@/lib/utils"

/*
 * Layout primitives (docs/DESIGN_GUIDELINES.md §5 One scroller per band,
 * Side by side).
 *
 * - The PAGE scrolls (`#main`), nothing else in the same horizontal band.
 *   Two regions next to each other never both scroll; an aside never has its
 *   own `overflow-y-auto` / `max-h`. A long list goes below, into a tab, a
 *   Sheet or a `ShowAllButton` / `FadeScroll` that is the ONLY scroller of
 *   its band.
 * - Widgets side by side share a height (they stretch) and divide the width
 *   deliberately; a short widget next to a tall one is stacked, reflowed or
 *   moved into the header stats instead of leaving a hole.
 */

/**
 * Official viewport floors and ultrawide verification widths for the panel kit:
 * - `mobile`: `375px` minimum supported mobile viewport
 * - `desktop`: `1024px` minimum supported desktop viewport
 * - `ultrawide`: `[1920, 2560, 3440]` large/ultrawide scaling check widths
 */
export const VIEWPORT_FLOORS = {
  mobile: 375,
  desktop: 1024,
  ultrawide: [1920, 2560, 3440],
} as const

const ASIDE_WIDTH = {
  sm: "@min-[56rem]/page:grid-cols-[minmax(0,1fr)_18rem] @min-[72rem]/page:grid-cols-[minmax(0,1fr)_20rem]",
  // Fluid (a fixed 416px aside left a 495px form at 1280): the
  // editing column gets the width, the status column its share.
  md: "@min-[56rem]/page:grid-cols-[minmax(0,1fr)_minmax(18rem,30%)]",
  lg: "@min-[56rem]/page:grid-cols-[minmax(0,1fr)_minmax(22rem,36%)]",
  half: "@min-[56rem]/page:grid-cols-2",
} as const

/**
 * Main column + an aside on the right from `lg` (stacked below it under
 * `lg`, aside after main). The aside is `sticky` (top-6) so a short summary
 * stays in view while the main column scrolls with the PAGE; it never
 * scrolls on its own. Set `sticky={false}` for an aside that may be taller
 * than the window (a list): then it just sits beside main and scrolls with
 * the page. `asideFirst` puts it above main on phones (a status summary).
 *
 * A card in the aside is as tall as its content. The sticky aside is capped
 * at the page area less the gap above and below it (`ASIDE_CAP`); a card
 * that would pass the cap stops there and its content scrolls inside. So
 * never give an aside, a card or a scroll area in it a height.
 *
 *   <MainAside aside={<LiveStatus ... />}>
 *     <EditForm ... />
 *   </MainAside>
 */
/**
 * THE sticky offset for every aside / TOC that stays in view (one value
 * app-wide): 24px, the page's own margin, so a stuck aside stands as far from
 * the top bar as the page does. The two columns are one block: 8px apart.
 */
export const STICKY_TOP = "@min-[56rem]/page:top-6"

/**
 * A sticky aside is never taller than the page area (`--page-area-h`,
 * app/kit.css) less that gap above and below. Its children share the room:
 * a card shrinks to it and its content scrolls inside.
 */
const ASIDE_CAP =
  "@min-[56rem]/page:max-h-[calc(var(--page-area-h)-3rem)] @min-[56rem]/page:[&>[data-slot=card-stack]]:contents @min-[56rem]/page:*:min-h-0 @min-[56rem]/page:[&_[data-slot=card]]:min-h-0 @min-[56rem]/page:[&_[data-slot=card-header]]:shrink-0 @min-[56rem]/page:[&_[data-slot=card-content]]:min-h-0 @min-[56rem]/page:[&_[data-slot=card-content]]:overflow-y-auto"

export function MainAside({
  children,
  aside,
  width = "md",
  sticky = true,
  asideFirst = false,
  label,
  className,
}: {
  children: React.ReactNode
  aside: React.ReactNode
  /** Aside column: sm 18/20rem, md 30% (min 18rem), lg 36% (min 22rem), half = two equal columns. */
  width?: keyof typeof ASIDE_WIDTH
  /** Sticky from lg (a short summary). Off for an aside longer than the window. */
  sticky?: boolean
  /** On phones show the aside above main. */
  asideFirst?: boolean
  /** Accessible name of the aside landmark. */
  label?: string
  className?: string
}) {
  return (
    <div
      data-slot="main-aside"
      className={cn(
        "grid min-w-0 items-start gap-2",
        // Dropped under a table or a titled section it starts a new block:
        // the page's gap (16px on a phone), not the pager's 8px. Under cards
        // it stays one block with them.
        "sm:@max-[56rem]/page:has-[>div_:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-6 max-sm:has-[>div_:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-4",
        ASIDE_WIDTH[width],
        className
      )}
    >
      <div
        className={cn(
          "grid min-w-0 gap-2",
          asideFirst && "@max-[56rem]/page:order-2"
        )}
      >
        {children}
      </div>
      <aside
        aria-label={label}
        className={cn(
          // A column, so its children can give way under the cap.
          "flex min-w-0 flex-col gap-2",
          sticky && cn("@min-[56rem]/page:sticky", STICKY_TOP, ASIDE_CAP),
          asideFirst && "@max-[56rem]/page:order-1"
        )}
      >
        {aside}
      </aside>
    </div>
  )
}

const MIN_WIDTH = {
  "16rem": "[--card-min:16rem]",
  "20rem": "[--card-min:20rem]",
  "24rem": "[--card-min:24rem]",
  "28rem": "[--card-min:28rem]",
} as const

/**
 * Cards side by side that share a row's height (they stretch: a Card inside
 * fills its cell) and reflow by width, never one tall card next to a short
 * one with a hole under it. `min` is the narrowest a card may get before
 * the grid drops a column; `cols` caps the columns. The cards' own content
 * decides the height; put the longer, list-like card LAST so a reflow puts
 * it at the bottom.
 *
 * The cards read as one block: 8px apart, the gap a filter row has to what
 * it filters, while the block itself keeps the page's gap to its neighbours.
 *
 *   <CardGrid min="20rem" cols={3}>
 *     <Card>...</Card><Card>...</Card><Card>...</Card>
 *   </CardGrid>
 */
export function CardGrid({
  children,
  min = "20rem",
  cols = 3,
  className,
}: {
  children: React.ReactNode
  min?: keyof typeof MIN_WIDTH
  cols?: 2 | 3 | 4
  className?: string
}) {
  return (
    <div
      data-slot="card-grid"
      className={cn(
        "grid min-w-0 items-stretch gap-2 *:min-w-0",
        MIN_WIDTH[min],
        // auto-fill with a cap: max(min, (100% - gaps) / cols) per column so
        // 1–2 filtered cards keep card proportions instead of stretching 100%.
        cols === 2 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-0.5rem)/2))),1fr))]",
        cols === 3 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-1rem)/3))),1fr))]",
        cols === 4 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-1.5rem)/4))),1fr))]",
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * Cards above one another that read as one block (a dashboard's figures, then
 * its charts): the same 8px a CardGrid keeps between its cards, so rows and
 * columns match. What is not part of the block (a titled Section, a table,
 * tabs) goes after it, at the page's own 24px; a Section inside keeps that
 * 24px above it.
 *
 *   <CardStack>
 *     <KpiCardGrid>...</KpiCardGrid>
 *     <CardGrid cols={2}>...</CardGrid>
 *   </CardStack>
 */
export function CardStack({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="card-stack"
      className={cn(
        "grid min-w-0 grid-cols-1 gap-2 *:min-w-0 [&>section:not(:first-child)]:mt-2 sm:[&>section:not(:first-child)]:mt-4",
        className
      )}
    >
      {children}
    </div>
  )
}
