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
  /** A live Freshness line, under the title. */
  freshness?: React.ReactNode
  /** Badges next to the title: status, category, copy button. */
  meta?: React.ReactNode
  mono?: boolean
  className?: string
}) {
  const liveLine = freshness ?? status
  const hasActions = Boolean(actions)
  const hasMeta = Boolean(meta)
  return (
    // Off-row badges (status, region, tags by the title) take the regular
    // size (docs/DESIGN_GUIDELINES.md §4 Badges). The back link (its only
    // direct link) gets the 40px touch hit area of a button.
    <header
      data-badge-size="regular"
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-3 pointer-coarse:gap-4 [&>a]:touch-hit [&>a]:relative",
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
      {/* Title + meta left, actions right on the title's 32px line, liveLine
          and description under both (full width). Below 56rem (@container/page)
          two or more actions wrap cleanly below the description and drop col-2
          so row 1 keeps 100% width with no phantom gutter. On very narrow
          containers (< 28rem), a single action beside title + meta badges also
          wraps so the title and badges are never crushed. */}
      <div
        className={cn(
          "grid gap-x-3 gap-y-1 sm:gap-x-6",
          hasActions
            ? cn(
                "grid-cols-[minmax(0,1fr)_auto]",
                "@max-[56rem]/page:has-[>[data-slot=page-actions]>*:nth-child(2)]:grid-cols-[minmax(0,1fr)]",
                "@max-[56rem]/page:has-[>[data-slot=page-actions]>:only-child:not(button,a,[role=button])>*:nth-child(2)]:grid-cols-[minmax(0,1fr)]",
                hasMeta && "@max-[28rem]/page:grid-cols-[minmax(0,1fr)]"
              )
            : "grid-cols-[minmax(0,1fr)]"
        )}
      >
        <div className="col-start-1 row-start-1 flex min-h-8 min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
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
          {meta ? (
            <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 self-start">
              {meta}
            </div>
          ) : null}
        </div>
        {liveLine ? (
          <div
            data-slot="page-status"
            className="col-span-full row-start-2 flex min-h-7 items-center text-sm"
          >
            {liveLine}
          </div>
        ) : null}
        {description ? (
          <p className="col-span-full max-w-3xl text-sm text-pretty text-muted-foreground">
            {description}
          </p>
        ) : null}
        {actions ? (
          <div
            data-slot="page-actions"
            className={cn(
              "col-start-2 row-start-1 flex min-h-8 max-w-full flex-wrap items-center justify-end gap-2 self-start",
              "@max-[56rem]/page:has-[>*:nth-child(2)]:col-span-full @max-[56rem]/page:has-[>*:nth-child(2)]:col-start-1 @max-[56rem]/page:has-[>*:nth-child(2)]:row-start-auto @max-[56rem]/page:has-[>*:nth-child(2)]:mt-2 @max-[56rem]/page:has-[>*:nth-child(2)]:justify-start",
              "@max-[56rem]/page:has-[>:only-child:not(button,a,[role=button])>*:nth-child(2)]:col-span-full @max-[56rem]/page:has-[>:only-child:not(button,a,[role=button])>*:nth-child(2)]:col-start-1 @max-[56rem]/page:has-[>:only-child:not(button,a,[role=button])>*:nth-child(2)]:row-start-auto @max-[56rem]/page:has-[>:only-child:not(button,a,[role=button])>*:nth-child(2)]:mt-2 @max-[56rem]/page:has-[>:only-child:not(button,a,[role=button])>*:nth-child(2)]:justify-start",
              hasMeta &&
                "@max-[28rem]/page:col-span-full @max-[28rem]/page:col-start-1 @max-[28rem]/page:row-start-auto @max-[28rem]/page:mt-2 @max-[28rem]/page:justify-start"
            )}
          >
            {actions}
          </div>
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
      className="-ml-1 inline-flex w-fit max-w-full min-w-0 items-center gap-0.5 rounded-md px-1 text-sm text-muted-foreground transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-halo"
    >
      <ChevronLeftIcon className="-ml-1 size-4 shrink-0" aria-hidden />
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

/** A titled block inside a page, for content that doesn't need a Card. */
export function Section({
  id,
  title,
  description,
  note,
  actions,
  inset,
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
  /**
   * Align the section title to the `x = 16px` framed surface axis (`pl-4`).
   * Omit to auto-detect framed surface children (`Card`, tables, `Facts`,
   * `.surface`, etc.) while keeping unframed `<p>` / `<Tabs>` flush (`pl-0`).
   */
  inset?: boolean
  children: React.ReactNode
  className?: string
}) {
  const titleId = id ? `${id}-title` : undefined
  return (
    <section
      id={id}
      data-slot="section"
      data-inset={inset === undefined ? "auto" : String(inset)}
      aria-labelledby={titleId}
      className={cn(
        "group/section grid grid-cols-[minmax(0,1fr)] content-start gap-3",
        className
      )}
    >
      {/* Title left, actions right; the title claims 12rem so descriptions
          never push actions down, while wide actions drop onto their own line
          instead of overflowing the page. Left inset aligns Section headings
          onto the framed content text axis when framing a surface (or inset={true})
          and stays flush over unframed prose/tabs; plain-text note aligns on
          the interior right axis while bordered actions stay flush (pr-0). */}
      <div
        data-slot="section-header"
        data-badge-size="regular"
        data-has-note={note ? "" : undefined}
        data-has-actions={actions ? "" : undefined}
        className={cn(
          "flex flex-wrap justify-between gap-x-4 gap-y-2",
          inset === true ? (note && !actions ? "px-4" : "pl-4") : "pl-0",
          actions
            ? description
              ? "items-start"
              : "items-center"
            : "items-baseline"
        )}
      >
        <div className="grid min-w-0 flex-[1_1_12rem] gap-0.5">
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
            <span className="text-xs leading-4 text-muted-foreground tabular-nums">
              {note}
            </span>
            <div className="flex min-h-8 max-w-full min-w-0 flex-wrap items-center gap-2">
              {actions}
            </div>
          </div>
        ) : note ? (
          <span className="text-xs leading-4 text-muted-foreground tabular-nums sm:shrink-0">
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
