import { cn } from "@/lib/utils"

/*
 * Layout primitives (docs/DESIGN_GUIDELINES.md §2 Layout, One scroller per band,
 * Side by side).
 *
 * - The PAGE scrolls (`#main`), and widgets never carry ad-hoc fixed heights.
 *   The one exception is an opt-in sticky `<MainAside sticky>`, which caps
 *   itself to the visible page area (`ASIDE_CAP`) so a stuck live companion
 *   never clips below the viewport: a single card scrolls its `CardContent`,
 *   while a multi-card aside scrolls as one container. Static entity detail
 *   rails keep the default `sticky={false}` and scroll calmly with the page.
 *   For genuinely tall content (a long list), leave `sticky={false}` or place
 *   it below, into a tab, a `Dialog`, or a `ShowAllButton` / `FadeScroll`.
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
  // Fluid 68:32 split: gives the main column generous width while keeping
  // right-rail cards roomy from 1024px through ultrawide.
  md: "@min-[56rem]/page:grid-cols-[minmax(0,1fr)_minmax(20rem,32%)]",
  lg: "@min-[56rem]/page:grid-cols-[minmax(0,1fr)_minmax(22rem,36%)]",
  half: "@min-[56rem]/page:grid-cols-2",
} as const

/**
 * Main column + an aside on the right from `@min-[56rem]/page` (stacked below
 * it under `56rem`, aside after main). By default (`sticky={false}`), the
 * aside stays calmly anchored in normal document flow alongside main — right
 * for static entity detail rails. Pass `sticky` only for a live/interactive
 * companion aside (payload inspector, live preview) that should stay in view
 * at `top-6` while main scrolls. `asideFirst` puts it above main when stacked
 * (a status summary).
 *
 * A card in the aside is as tall as its content. A sticky aside is capped
 * at the page area less the gap above and below it (`ASIDE_CAP`): a single
 * card shrinks to the cap with its content scrolling inside, while a
 * multi-card aside scrolls as a single container so two independent scrollbars
 * never stack in one band. Never give an aside, a card or a scroll area in it
 * a fixed height.
 *
 *   <MainAside aside={<MetadataCard ... />}>
 *     <DetailCards ... />
 *   </MainAside>
 *
 *   <MainAside sticky aside={<PayloadInspector ... />}>
 *     <LiveFeed ... />
 *   </MainAside>
 */
/**
 * THE sticky offset for every aside / TOC that stays in view (one value
 * app-wide): 24px, the page's own margin, so a stuck aside stands as far from
 * the top bar as the page does. The two columns are one block: `--card-gap`
 * apart (12px desktop, 8px phone).
 */
export const STICKY_TOP = "@min-[56rem]/page:top-6"

/**
 * A sticky aside is never taller than the page area (`--page-area-h`,
 * app/kit.css) less that gap above and below. Single-card asides keep their
 * header and footer pinned while `CardContent` scrolls (with focus-ring
 * clearance); multi-card asides scroll as one container so there is never more
 * than one scrollbar per aside.
 */
const ASIDE_CAP = [
  "@min-[56rem]/page:max-h-[calc(var(--page-area-h)-3rem)]",
  "@min-[56rem]/page:[&>[data-slot=card-stack]]:contents",
  // Single-card sticky aside: card shrinks to fit cap, CardContent scrolls cleanly.
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:grid-rows-[minmax(0,1fr)]",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:*:min-h-0",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card]]:min-h-0",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card]]:max-h-full",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-header]]:shrink-0",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-footer]]:shrink-0",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:min-h-0",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:overflow-y-auto",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:supports-[animation-timeline:scroll()]:scroll-fade-y",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:[--scroll-fade-reveal:--spacing(3)]",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:[--scroll-fade-size:--spacing(4)]",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:py-1",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:-my-1",
  "@min-[56rem]/page:not-has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card-content]]:scroll-py-1",
  // Multi-card sticky aside (direct siblings, CardStack, or plain wrapper): single scroll container on <aside>.
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:content-start",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:overflow-y-auto",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:supports-[animation-timeline:scroll()]:scroll-fade-y",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[--scroll-fade-reveal:--spacing(3)]",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[--scroll-fade-size:--spacing(4)]",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:p-0.5",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:-m-0.5",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:scroll-py-1",
  "@min-[56rem]/page:has-[>:nth-child(2),>[data-slot=card-stack]>:nth-child(2),>*>[data-slot=card]~[data-slot=card]]:[&_[data-slot=card]]:shrink-0",
].join(" ")

export function MainAside({
  children,
  aside,
  width = "md",
  sticky = false,
  asideFirst = false,
  label,
  className,
}: {
  children: React.ReactNode
  aside: React.ReactNode
  /** Aside column: sm 18/20rem, md 32% (min 20rem), lg 36% (min 22rem), half = two equal columns. */
  width?: keyof typeof ASIDE_WIDTH
  /** Opt-in sticky from `@min-[56rem]/page` for live/interactive companion asides. Off by default for static detail rails. */
  sticky?: boolean
  /** When stacked (`< 56rem`), show the aside above main. */
  asideFirst?: boolean
  /** Accessible name of the aside landmark. */
  label?: string
  className?: string
}) {
  return (
    <div
      data-slot="main-aside"
      className={cn(
        "grid min-w-0 items-start gap-(--card-gap)",
        // Dropped under a table or a titled section it starts a new block:
        // the page's gap (16px on a phone), not the card gap. Under cards
        // (or when `asideFirst` places a card aside above a leading main card)
        // it stays one block with them.
        asideFirst
          ? "sm:@max-[56rem]/page:has-[>div>:first-child:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-6 max-sm:has-[>div>:first-child:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-4"
          : "sm:@max-[56rem]/page:has-[>div_:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-6 max-sm:has-[>div_:is(section,[data-slot=data-table],[data-slot=list-table])]:gap-4",
        ASIDE_WIDTH[width],
        className
      )}
    >
      <div
        className={cn(
          "grid min-w-0 gap-(--card-gap)",
          asideFirst && "@max-[56rem]/page:order-2"
        )}
      >
        {children}
      </div>
      <aside
        aria-label={label}
        className={cn(
          // Grid matching main's column so stacked aside cards share --card-gap
          // and top-align cleanly with main under the parent's items-start.
          "grid min-w-0 gap-(--card-gap)",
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
  "19rem": "[--card-min:19rem]",
  "20rem": "[--card-min:20rem]",
  "24rem": "[--card-min:24rem]",
  "28rem": "[--card-min:28rem]",
} as const

/**
 * Cards side by side that share a row's height (they stretch: a Card inside
 * fills its cell) and reflow by width, never one tall card next to a short
 * one with a hole under it. `min` is the narrowest a card may get before
 * the grid drops a column (default `"19rem"` = 304px, fitting 3-up cleanly at
 * 1280px); `cols` caps the columns. The cards' own content decides the height;
 * put the longer, list-like card LAST so a reflow puts it at the bottom.
 *
 * Infographic/widget cards sit `--card-gap` apart (12px desktop, 8px phone).
 * Collection entry cards (`density="entries"`, or automatically whenever the
 * grid holds `LinkCard` items) tighten to `8px` (`0.5rem`) so scannable item
 * grids read as compact records while keeping the page's block gap around them.
 *
 *   <CardGrid min="19rem" cols={3}>
 *     <Card>...</Card><Card>...</Card><Card>...</Card>
 *   </CardGrid>
 */
export function CardGrid({
  children,
  min = "19rem",
  cols = 3,
  density = "default",
  className,
}: {
  children: React.ReactNode
  min?: keyof typeof MIN_WIDTH
  cols?: 2 | 3 | 4
  /** `"default"`: 12px desktop / 8px phone (`--card-gap`); `"entries"`: 8px for collection entry cards (auto-applied to `LinkCard` grids). */
  density?: "default" | "entries"
  className?: string
}) {
  return (
    <div
      data-slot="card-grid"
      data-density={density}
      className={cn(
        "grid min-w-0 items-stretch gap-(--card-gap) *:min-w-0",
        density === "entries"
          ? "[--card-gap:0.5rem]"
          : "[&:has(>[data-slot=link-card])]:[--card-gap:0.5rem]",
        MIN_WIDTH[min],
        // auto-fill with a cap: max(min, (100% - gaps) / cols) per column so
        // 1–2 filtered cards keep card proportions instead of stretching 100%.
        cols === 2 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-var(--card-gap))/2))),1fr))]",
        cols === 3 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-var(--card-gap)*2)/3))),1fr))]",
        cols === 4 &&
          "grid-cols-[repeat(auto-fill,minmax(min(100%,max(var(--card-min),calc((100%-var(--card-gap)*3)/4))),1fr))]",
        className
      )}
    >
      {children}
    </div>
  )
}

const SPLIT_RATIO = {
  "2:1":
    "@min-[56rem]/page:grid-cols-3 @min-[56rem]/page:[&>*:first-child]:col-span-2",
  "1:2":
    "@min-[56rem]/page:grid-cols-3 @min-[56rem]/page:[&>*:last-child]:col-span-2",
  "3:2":
    "@min-[56rem]/page:grid-cols-5 @min-[56rem]/page:[&>*:first-child]:col-span-3 @min-[56rem]/page:[&>*:last-child]:col-span-2",
  "2:3":
    "@min-[56rem]/page:grid-cols-5 @min-[56rem]/page:[&>*:first-child]:col-span-2 @min-[56rem]/page:[&>*:last-child]:col-span-3",
} as const

/**
 * Asymmetric two-card stretched row (`2:1`, `1:2`, `3:2`, or `2:3`) from
 * `@min-[56rem]/page`, collapsing to a single column below `56rem`. Both cards
 * stretch to equal height and sit `--card-gap` apart (12px desktop, 8px phone).
 *
 *   <SplitRow ratio="2:1">
 *     <ChartCard ... />
 *     <Card ... />
 *   </SplitRow>
 */
export function SplitRow({
  children,
  ratio = "2:1",
  className,
}: {
  children: React.ReactNode
  /** Column share from `@min-[56rem]/page`. Default `"2:1"`. */
  ratio?: keyof typeof SPLIT_RATIO
  className?: string
}) {
  return (
    <div
      data-slot="split-row"
      className={cn(
        "grid min-w-0 grid-cols-1 items-stretch gap-(--card-gap) *:min-w-0",
        SPLIT_RATIO[ratio],
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * Cards above one another that read as one block (a dashboard's figures, then
 * its charts): the same `--card-gap` (12px desktop, 8px phone) a CardGrid
 * keeps between its cards, so rows and columns match. What is not part of the
 * block (a titled Section, a table, tabs) goes after it, at the page's own
 * 24px (16px phone); a `<section>` inside keeps symmetric 24px (16px phone)
 * clearance above and below it without doubling between adjacent sections.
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
        "grid min-w-0 grid-cols-1 gap-(--card-gap) *:min-w-0 [&>section:not(:first-child)]:mt-[calc(1rem-var(--card-gap))] sm:[&>section:not(:first-child)]:mt-[calc(1.5rem-var(--card-gap))] [&>section:not(:last-child):not(:has(+section))]:mb-[calc(1rem-var(--card-gap))] sm:[&>section:not(:last-child):not(:has(+section))]:mb-[calc(1.5rem-var(--card-gap))]",
        className
      )}
    >
      {children}
    </div>
  )
}
