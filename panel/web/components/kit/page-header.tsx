import { Fragment, Suspense } from "react"
import Link from "next/link"
import { ChevronLeftIcon } from "lucide-react"

import { BackButton } from "@/components/kit/nav-trail"
import { cn } from "@/lib/utils"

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
  mono = false,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  back?: { href: string; label: string }
  actions?: React.ReactNode
  /** Alias of `freshness`. */
  status?: React.ReactNode
  /** A live Freshness line, beside the title. */
  freshness?: React.ReactNode
  /** Badges next to the title: status, category, copy button. */
  meta?: React.ReactNode
  mono?: boolean
  className?: string
}) {
  const liveLine = freshness ?? status
  return (
    // Off-row badges (status, region, tags by the title) take the regular
    // size (docs/DESIGN_GUIDELINES.md §6 Badges). The back link (its only
    // direct link) gets the 40px touch hit area of a button.
    <header
      data-badge-size="regular"
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-3 [&>a]:touch-hit [&>a]:relative",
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
      {/* Title + meta left, actions right on the title's 32px line, the
          description under both (full width). One action stays on the
          title line at every width; below 56rem (@container/page) two or more
          go below the description (so a tablet or collapsed-aside page never
          squeezes the title into a column), so the description never gets
          pushed away from its title. */}
      <div
        className={cn(
          "grid gap-x-3 gap-y-1 sm:gap-x-6",
          // Rows: title line, freshness, description, wrapped actions.
          actions
            ? "grid-cols-[minmax(0,1fr)_auto]"
            : "grid-cols-[minmax(0,1fr)]"
        )}
      >
        <div
          className={cn(
            "col-start-1 row-start-1 flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
          )}
        >
          {/* tabIndex -1 is rendered, not set later: route changes and the
              skip link focus the h1, and an attribute added by script
              before hydration is a mismatch. */}
          <h1
            tabIndex={-1}
            // A mono title is an identifier (a slug, a key): never translated.
            translate={mono ? "no" : undefined}
            className={cn(
              // Every title line is a 32px line box, the actions' height, so a
              // wrapped (mono) title's first line shares the actions' centre.
              "max-w-full min-w-0 leading-8 font-semibold text-balance [overflow-wrap:anywhere] outline-none",
              mono
                ? "font-mono text-xl tracking-normal"
                : "font-heading text-2xl tracking-tight"
            )}
          >
            {typeof title === "string" ? withBreaks(title) : title}
          </h1>
          {meta ? <span className="contents">{meta}</span> : null}
        </div>
        {liveLine ? (
          <div
            data-slot="page-status"
            className="col-span-full row-start-2 -mt-0.5 flex min-h-6 items-center text-sm"
          >
            {liveLine}
          </div>
        ) : null}
        {actions ? (
          <div
            data-slot="page-actions"
            className={cn(
              "col-start-2 row-start-1 flex min-h-8 max-w-full flex-wrap items-center justify-end gap-2 self-start",
              "@max-[56rem]/page:has-[>:nth-child(2)]:col-span-2 @max-[56rem]/page:has-[>:nth-child(2)]:col-start-1 @max-[56rem]/page:has-[>:nth-child(2)]:row-start-4 @max-[56rem]/page:has-[>:nth-child(2)]:mt-2 @max-[56rem]/page:has-[>:nth-child(2)]:justify-start",
              "@max-[56rem]/page:has-[>div>:nth-child(2)]:col-span-2 @max-[56rem]/page:has-[>div>:nth-child(2)]:col-start-1 @max-[56rem]/page:has-[>div>:nth-child(2)]:row-start-4 @max-[56rem]/page:has-[>div>:nth-child(2)]:mt-2 @max-[56rem]/page:has-[>div>:nth-child(2)]:justify-start"
            )}
          >
            {actions}
          </div>
        ) : null}
        {description ? (
          <p className="col-span-full row-start-3 max-w-3xl text-sm text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
    </header>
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
      className="-ml-1 inline-flex w-fit max-w-full min-w-0 items-center gap-0.5 rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo"
    >
      <ChevronLeftIcon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{back.label}</span>
    </Link>
  )
}

/** Identifiers have no spaces: let them wrap after `_ . - &` first (never inside a "14:00"). */
function withBreaks(text: string) {
  const parts = text.split(/(?<=[_.\-&])/)
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ))
}

/** A titled block inside a page, for content that doesn’t need a Card. */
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
  children: React.ReactNode
  className?: string
}) {
  const titleId = id ? `${id}-title` : undefined
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] content-start gap-3",
        className
      )}
    >
      {/* Title left, actions right and top-aligned with the title; the title
          claims 12rem so descriptions never push actions down, while wide
          actions drop onto their own line instead of overflowing the page. */}
      <div
        data-badge-size="regular"
        className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2"
      >
        <div className="grid min-w-0 flex-[1_1_12rem] gap-0.5">
          {/* A 32px line, the actions' row height: 28px (sm) and 32px
              (default, Segmented) actions both centre on it. */}
          <h2
            id={titleId}
            className="font-heading text-base leading-8 font-semibold tracking-tight text-balance"
          >
            {title}
          </h2>
          {description ? (
            <p className="max-w-3xl text-sm text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {note && actions ? (
          <div className="flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-xs leading-8 text-muted-foreground tabular-nums">
              {note}
            </span>
            <div className="flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-2">
              {actions}
            </div>
          </div>
        ) : note ? (
          <span className="text-xs leading-8 text-muted-foreground tabular-nums sm:shrink-0">
            {note}
          </span>
        ) : actions ? (
          <div className="flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  )
}
