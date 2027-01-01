import { Fragment, isValidElement, Suspense } from "react"
import Link from "next/link"
import { ChevronLeftIcon } from "lucide-react"

import { BackButton } from "@/components/kit/nav-trail"
import {
  PageActions,
  TitleRow,
  type PageAction,
} from "@/components/kit/page-actions"
import { textWidth } from "@/lib/text-width"
import { CopyButton } from "@/components/kit/copy-button"
import { cn } from "@/lib/utils"

/*
 * The title's line of a page (PageHeader, and its placeholder in PageSkeleton):
 * title and badges left, actions right while the whole line fits, else under
 * it. Plain wrapping, so the first paint is right without a script.
 */
export const TITLE_ROW =
  "group/title-row flex flex-wrap gap-x-3 gap-y-3 sm:gap-x-6 data-[actions=beside]:flex-nowrap"
// What stands under the title is contained: its length never sends the actions down.
export const TITLE_CELL =
  "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-1 grow-[99999] basis-[var(--title-basis,auto)] group-data-[actions=below]/title-row:basis-full"
export const TITLE_ACTIONS = cn(
  "flex min-h-8 max-w-full shrink-0 grow flex-wrap items-center gap-2 self-start group-data-[actions=beside]/title-row:flex-nowrap",
  // Beside the title a 40px touch button keeps the 32px line and its centre.
  // Under it only there is room behind the buttons: that room gives the 4px
  // above and below back.
  "pointer-coarse:-my-1 pointer-coarse:after:-ml-2 pointer-coarse:after:aspect-[1/10] pointer-coarse:after:max-h-12 pointer-coarse:after:min-w-0 pointer-coarse:after:flex-1"
)

/**
 * The top of every screen: an optional "← Back to <parent>" button (it
 * retraces the tab's journey; the breadcrumb's ancestors jump to a
 * section), a title, optional `meta` badges next to the title, an optional
 * `description` (omit by default unless communicating a non-obvious constraint
 * or live count), and actions on the right. Identifiers (project, pool, job
 * names) set `mono` so they read as the exact string the backend uses.
 *
 * The title line is 32px on every screen. `freshness` (a live `Freshness`
 * line; alias `status`) stands on its own line under the title, so its text,
 * which changes width every second, never pushes the title's badges or the
 * actions around. Never pass a `StatusBadge` to `freshness` — status badges
 * belong in `meta` beside the title or in a `Facts` / table cell.
 *
 * Tabs never stand in the header: a `TabsList` stands over what it switches,
 * in the page's content.
 */
export function PageHeader({
  title,
  description,
  back,
  actions,
  status,
  freshness,
  meta,
  copy,
  mono = false,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  back?: { href: string; label: string }
  /**
   * What the page can do, as a list: the header draws the buttons, holds the
   * others back while one runs, and on a phone folds what does not fit behind
   * the dots (`PageActions`). A single control of another kind is passed as is.
   */
  actions?: React.ReactNode | readonly PageAction[]
  /** Alias of `freshness`. */
  status?: React.ReactNode
  /** A live Freshness line, under the title. */
  freshness?: React.ReactNode
  /**
   * Badges next to the title: status, category. A key among them has its own
   * copy button right behind it, in one span.
   */
  meta?: React.ReactNode
  /** What the title is ("name"), when it is worth copying: a copy button right after it. */
  copy?: string
  mono?: boolean
  className?: string
}) {
  const liveLine = freshness ?? status
  const actionButtons = isActionList(actions) ? (
    actions.length > 0 ? (
      <PageActions actions={actions} />
    ) : null
  ) : (
    actions
  )
  // tabIndex -1 is rendered, not set later: route changes and the
  // skip link focus the h1, and an attribute added by script
  // before hydration is a mismatch.
  const heading = (
    <h1
      tabIndex={-1}
      // A mono title is an identifier (a slug, a key): never translated.
      translate={mono ? "no" : undefined}
      className={cn(
        // Every title line is a 32px line box, the actions' height, so a
        // wrapped (mono) title's first line shares the actions' centre.
        // `leading-8` follows the size, which sets its own line height.
        "max-w-full min-w-0 font-semibold text-balance [overflow-wrap:anywhere] outline-none",
        mono
          ? "font-mono text-xl leading-8 tracking-normal"
          : // A pixel up: the middle of the badges and buttons beside it then lies
            // between those of its capitals and its small letters. In line with
            // the capitals, a badge stands 2.5px too high beside a name like "api".
            "relative -top-px font-heading text-2xl leading-8 tracking-tight"
      )}
    >
      {typeof title === "string" ? withBreaks(title) : title}
    </h1>
  )
  const titleCell = (
    <div
      style={
        // A title without badges may take two lines before the actions go
        // below it, but never breaks a word for them.
        actionButtons && !meta && typeof title === "string"
          ? ({
              "--title-basis": `${twoLines(title, mono)}rem`,
            } as React.CSSProperties)
          : undefined
      }
      className={TITLE_CELL}
    >
      <div className="flex min-h-8 min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 has-[[data-slot=page-meta]_[data-slot=badge],[data-slot=page-meta]_[data-slot=status-badge],[data-slot=page-meta]_[data-slot=tag],[data-slot=page-meta]_[data-slot=button],[data-slot=page-meta]_[data-slot=entity-chip]]:items-start">
        {copy !== undefined && typeof title === "string" ? (
          // The button stands at the end of the title's first line, never on a line of its own.
          <div className="flex max-w-full min-w-0 items-start gap-1">
            {heading}
            <span className="flex h-8 shrink-0 items-center">
              <CopyButton value={title} label={copy} />
            </span>
          </div>
        ) : (
          heading
        )}
        {meta ? (
          <div
            data-slot="page-meta"
            className="flex max-w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 *:max-w-full *:min-w-0 has-[[data-slot=badge],[data-slot=status-badge],[data-slot=tag],[data-slot=button],[data-slot=entity-chip]]:min-h-8 has-[[data-slot=badge],[data-slot=status-badge],[data-slot=tag],[data-slot=button],[data-slot=entity-chip]]:items-center has-[[data-slot=badge],[data-slot=status-badge],[data-slot=tag],[data-slot=button],[data-slot=entity-chip]]:self-start [&>*>[data-slot=tag]]:shrink"
          >
            {meta}
          </div>
        ) : null}
      </div>
      {liveLine ? (
        <div
          data-slot="page-status"
          className="flex min-h-7 items-center text-sm contain-inline-size"
        >
          {liveLine}
        </div>
      ) : null}
      {description ? (
        <p className="max-w-3xl text-sm text-pretty text-muted-foreground contain-inline-size">
          {description}
        </p>
      ) : null}
    </div>
  )
  return (
    // Off-row badges (status, region, tags by the title) take the regular
    // size (docs/DESIGN_GUIDELINES.md §4 Badges). The back link (its only
    // direct link) gets the 40px touch hit area of a button.
    <header
      data-badge-size="regular"
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-2 pointer-coarse:gap-3 [&>a]:touch-hit [&>a]:relative",
        className
      )}
    >
      {back ? (
        // Retraces the journey (the page this tab came from, with its
        // filters); `back` is the fallback for a deep link or a reload.
        <Suspense fallback={<StaticBack back={back} />}>
          <BackButton fallback={back} />
        </Suspense>
      ) : null}
      {/* Title and badges left, actions right on the title's 32px line while
          both fit, else under it. */}
      {actionButtons ? (
        <TitleRow
          name={typeof title === "string" ? title : undefined}
          className={cn(
            TITLE_ROW,
            // 20px of the gap to spare for a longer word (Paused, Resume),
            // before a badge would wrap.
            meta && "gap-x-6 data-[actions=beside]:gap-x-1"
          )}
        >
          {titleCell}
          <div data-slot="page-actions" className={TITLE_ACTIONS}>
            {actionButtons}
          </div>
        </TitleRow>
      ) : (
        titleCell
      )}
    </header>
  )
}

function isActionList(
  actions: React.ReactNode | readonly PageAction[]
): actions is readonly PageAction[] {
  return (
    Array.isArray(actions) &&
    actions.every(
      (action) =>
        typeof action === "object" &&
        action !== null &&
        "label" in action &&
        !isValidElement(action)
    )
  )
}

function StaticBack({ back }: { back: { href: string; label: string } }) {
  return (
    // Match BackButton's quiet link markup so Suspense hydration never flashes
    // an outline button before BackButton resolves.
    // eslint-disable-next-line no-restricted-syntax -- the back link is the documented exception to "no clickable text"
    <Link
      href={back.href}
      aria-label={`Back to ${back.label}`}
      title={`Back to ${back.label}`}
      className="-ml-1 inline-flex w-fit max-w-full min-w-0 items-center gap-0.5 rounded-md px-1 text-sm text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo"
    >
      <ChevronLeftIcon className="-ml-1 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{back.label}</span>
    </Link>
  )
}

/** The room (rem) a title needs for two lines of about the same length, its longest word whole. */
function twoLines(title: string, mono: boolean) {
  const look = { size: mono ? 20 : 24, medium: true, mono }
  const word = Math.max(
    ...title.split(" ").map((part) => textWidth(part, look))
  )
  return Math.ceil(Math.max(word, textWidth(title, look) * 0.6)) / 16
}

/**
 * A name wraps between its words: one like "Tier-1" stays whole (it breaks
 * inside only when wider than the line). An identifier has no spaces, so it
 * wraps after `_ . - &` first (never inside a "14:00").
 */
function withBreaks(text: string): React.ReactNode {
  if (text.includes(" ")) {
    // Every second part is a word with more than letters and digits in it.
    return text.split(/([^ ]*[^\p{L}\p{N} ][^ ]*)/u).map((part, i) =>
      i % 2 ? (
        <span key={i} className="inline-block max-w-full">
          {withBreaks(part)}
        </span>
      ) : (
        part
      )
    )
  }
  const parts = text.split(/(?<=[_.\-&])/)
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ))
}

/**
 * A titled block inside a page, for content that doesn't need a Card. It stands
 * 8px above its block, the gap between filters and their table. Its actions
 * share the block's edge; bare text (heading, description, note) is 4px in,
 * where the block's rounded corner has straightened.
 */
export function Section({
  id,
  title,
  description,
  note,
  actions,
  children,
  className,
}: {
  /** Anchor id for the section; its h2 gets `<id>-title` and labels the region. */
  id?: string
  title: string
  description?: React.ReactNode
  /** Quiet metadata on the title row (count, cadence, range). */
  note?: React.ReactNode
  actions?: React.ReactNode
  /** @deprecated Has no effect: a heading is never moved in. */
  inset?: boolean
  children: React.ReactNode
  className?: string
}) {
  const titleId = id ? `${id}-title` : undefined
  return (
    <section
      id={id}
      data-slot="section"
      aria-labelledby={titleId}
      className={cn(
        "group/section grid grid-cols-[minmax(0,1fr)] content-start gap-2",
        className
      )}
    >
      {/* Title left, actions right. With a description the title claims only
          12rem, so the text never pushes actions down; without one it takes
          its own width, so a short note stays beside it. Wide actions drop
          onto their own line instead of overflowing the page. */}
      <div
        data-slot="section-header"
        data-badge-size="regular"
        className={cn(
          "flex flex-wrap justify-between gap-x-4 gap-y-2",
          actions
            ? description
              ? "items-start"
              : "items-center"
            : "items-baseline"
        )}
      >
        <div
          className={cn(
            "grid min-w-0 gap-0.5 px-1",
            description ? "flex-[1_1_12rem]" : "flex-auto"
          )}
        >
          <h2
            id={titleId}
            className="font-heading text-base leading-6 font-semibold tracking-tight text-balance [overflow-wrap:anywhere]"
          >
            {title}
          </h2>
          {description ? (
            <p className="max-w-3xl text-sm text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {note && actions ? (
          <div
            className={cn(
              "flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1",
              description && "-my-1"
            )}
          >
            <span className="px-1 text-xs leading-4 text-muted-foreground tabular-nums">
              {note}
            </span>
            <div className="flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-2">
              {actions}
            </div>
          </div>
        ) : note ? (
          <span className="px-1 text-xs leading-4 text-muted-foreground tabular-nums sm:shrink-0">
            {note}
          </span>
        ) : actions ? (
          <div
            className={cn(
              "flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-2",
              description && "-my-1"
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  )
}
