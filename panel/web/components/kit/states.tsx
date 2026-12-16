import { CircleAlertIcon, RefreshCwIcon, type LucideIcon } from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { CopyButton } from "@/components/kit/copy-button"
import { FormGrid } from "@/components/kit/form-layout"
import { CardStack } from "@/components/kit/layout"
import { PageSkeletonFrame } from "@/components/kit/page-frame"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { describeError } from "@/lib/api"
import { MIN_ACTION_MS } from "@/lib/min-duration"
import { cn } from "@/lib/utils"

/*
 * The states, one component per role (docs/DESIGN_GUIDELINES.md › States):
 *
 *   first load of a page      PageSkeleton (or DataTable/ListTable `loading`)
 *   a pane loading later      LoadingState
 *   nothing exists yet        EmptyState (with the next action)
 *   filters exclude all rows  NoMatches (a table's empty row, or its own panel)
 *   a request failed          ErrorState (`onRetry` adds the Retry button)
 *   raw backend output        ErrorBlock
 */

/** Nothing here yet: say what would be here and offer the next action. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  titleAs: Title = "h2",
  className,
}: {
  icon: LucideIcon
  title: string
  /** Heading level. "h1" when the empty state is the whole page (404s). */
  titleAs?: "h1" | "h2" | "h3"
  description: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <Empty
      className={cn(
        "border border-dashed in-[td,.surface,[data-slot=card]]:border-0 in-[td,.surface,[data-slot=card]]:p-4",
        className
      )}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          <Title
            tabIndex={Title === "h1" ? -1 : undefined}
            className={cn(
              Title === "h1"
                ? "text-lg font-semibold tracking-tight outline-none"
                : "text-sm font-medium"
            )}
          >
            {title}
          </Title>
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  )
}

/**
 * A request failed: what failed, one line the operator can act on, and a
 * retry. Keeps whatever data was already on screen; render it above or
 * below, not instead.
 *
 *   {poll.error ? <ErrorState what="jobs" stale={rows.length > 0} message={poll.error} onRetry={poll.reload} /> : null}
 *
 * Two looks, one owner:
 *   - nothing could load: the full box (title, the reason under it, Retry);
 *   - `stale` (a refresh failed and the last data is still on screen): a
 *     one-line 48px strip, "Could not refresh <what>", the reason beside it
 *     and Retry, so the data it sits over moves as little as possible.
 * `what` writes the title ("Could not load items" / "Could not refresh
 * items"); `title` replaces it.
 *
 * Pass `error` instead of `message` for a thrown value (an error boundary, a
 * caught ApiError): describeError (lib/api.ts) turns it into operator copy,
 * never a framework's own text. `reference` is shown small and copyable (an
 * error boundary's `digest`, to find the server log).
 */
export function ErrorState({
  title,
  what,
  stale = false,
  message,
  error,
  reference,
  onRetry,
  retrying = false,
  action,
  className,
}: {
  /** What went wrong, in full. Wins over `what`. */
  title?: string
  /** What failed to arrive, plural ("items"): the title says "Could not load" or, when `stale`, "Could not refresh" it. */
  what?: string
  /** The last data is still on screen: a one-line strip instead of the box. */
  stale?: boolean
  /** The line to show. Wins over `error`. */
  message?: string
  /** A thrown value, described with describeError when `message` is unset. */
  error?: unknown
  /** An id to quote when reporting it ("digest 3244499291"). */
  reference?: string | null
  /** Adds an outline "Retry" button. */
  onRetry?: () => Promise<unknown> | void
  /** A retry is in flight: the button spins and waits (it keeps focus). */
  retrying?: boolean
  /** Any other control in the Retry slot (a reset, a link); wins over `onRetry`. */
  action?: React.ReactNode
  className?: string
}) {
  const text = message ?? describeError(error)
  const heading =
    title ?? `Could not ${stale ? "refresh" : "load"} ${what ?? "this page"}`
  const control =
    action ??
    (onRetry ? (
      <ActionButton
        variant="outline"
        size="sm"
        icon={<RefreshCwIcon />}
        busy={retrying}
        minBusyMs={MIN_ACTION_MS}
        onAction={onRetry}
      >
        Retry
      </ActionButton>
    ) : null)
  if (stale) {
    return (
      <div
        role="alert"
        data-slot="error-strip"
        className={cn(
          "flex min-h-12 items-center gap-2 rounded-xl border border-danger-edge bg-danger-bg py-1.5 pr-2 pl-3",
          className
        )}
      >
        <CircleAlertIcon
          className="size-4 shrink-0 text-danger-fg"
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-sm break-words">
          <span className="font-medium text-danger-fg">{heading}</span>{" "}
          <span className="text-foreground">{text}</span>
          {reference ? (
            <span
              className="ml-1 font-mono text-xs text-muted-foreground select-all"
              translate="no"
            >
              {reference}
            </span>
          ) : null}
        </p>
        {control ? (
          <div className="flex shrink-0 items-center gap-2">{control}</div>
        ) : null}
      </div>
    )
  }
  return (
    <div
      role="alert"
      data-slot="error-state"
      className={cn(
        "grid gap-2 rounded-xl border border-danger-edge bg-danger-bg p-4",
        className
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <CircleAlertIcon
            className="mt-0.5 size-4 shrink-0 text-danger-fg"
            aria-hidden
          />
          <div className="grid min-w-0 flex-1 gap-1">
            <p className="text-sm font-medium text-danger-fg">{heading}</p>
            <p className="text-sm break-words text-foreground">{text}</p>
            {reference ? (
              <p className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <span>Reference</span>
                <span className="font-mono select-all" translate="no">
                  {reference}
                </span>
                <CopyButton
                  value={reference}
                  label="error reference"
                  size="icon-xs"
                />
              </p>
            ) : null}
          </div>
        </div>
        {control ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {control}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * A pane or section still loading inside a page that has rendered: a
 * spinner and what is coming. First page loads use `PageSkeleton` /
 * the table's `loading` instead.
 */
export function LoadingState({
  label = "Loading...",
  delay = 150,
  className,
}: {
  label?: string
  /** CSS reveal delay in ms before fading in (default 150ms; 0 for immediate). */
  delay?: number
  className?: string
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-center gap-2 py-6 text-sm text-muted-foreground",
        delay > 0 && "animate-skeleton-in",
        className
      )}
      style={
        delay > 0 && delay !== 150
          ? ({ "--skeleton-delay": `${delay}ms` } as React.CSSProperties)
          : undefined
      }
    >
      <Spinner aria-hidden />
      {label}
    </div>
  )
}

/**
 * Filters exclude everything: one line. As a table's `empty` it sits in the
 * table's own panel; anywhere else (cards, a tree) it draws the same panel,
 * so every list says it the same way: 8px under the filter bar. The way
 * out is the filter bar itself (each set filter's own × and Reset stay on
 * screen above an empty table), so the row carries no second Clear button. `what` is the
 * plural as the panel spells it ("jobs", or "Projects" for a named entity).
 */
export function NoMatches({ what = "rows" }: { what?: string }) {
  return (
    <div
      data-slot="no-matches"
      className="flex h-28 items-center justify-center surface p-4 text-center text-sm text-muted-foreground in-[td,.surface,[data-slot=card]]:contents"
    >
      <span>No {what} match these filters.</span>
    </div>
  )
}

/**
 * Raw output from the backend (an exception, a response body). Monospace,
 * wrapped, height-capped, copyable.
 */
export function ErrorBlock({
  children,
  label = "error output",
  className,
}: {
  children: string
  label?: string
  className?: string
}) {
  return (
    <div className={cn("relative", className)}>
      <pre
        tabIndex={0}
        role="region"
        aria-label={label}
        translate="no"
        className="max-h-56 overflow-auto rounded-lg border bg-control-readonly p-3 pr-10 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-halo"
      >
        {children}
      </pre>
      <div className="absolute top-1.5 right-1.5">
        <CopyButton value={children} label={label} size="icon-xs" />
      </div>
    </div>
  )
}

/** A figure still loading, for a KpiCard's or KpiStripItem's `value`: as tall
 *  as the text it stands in for. */
export function SkeletonFigure() {
  return <Skeleton className="h-[1em] w-20 max-w-full" />
}

/**
 * A card still loading: a title line and its body. Give it the real card's
 * height (`className="h-80"`); `children` replace the two bars.
 */
export function SkeletonCard({
  children,
  className,
}: {
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-4 surface p-4", className)}>
      {children ?? (
        <>
          <Skeleton className="h-5 w-2/5 shrink-0" />
          <Skeleton className="min-h-0 w-full flex-1" />
        </>
      )}
    </div>
  )
}

/**
 * The filter row above a list. Pass `pills` (default 2) when the real
 * `FilterBar` carries more pills so the skeleton wraps onto the same rows
 * on narrower desktops. `reset` (default true) reserves Reset's right-end
 * lane (`pr-22`), matching `FilterBar` with `onClear`.
 */
export function SkeletonFilters({
  pills = 2,
  reset = true,
}: {
  /** Number of filter pills beside the search box (default 2). */
  pills?: number
  /** Reserve Reset's right-end lane on desktop (`FilterBar` with `onClear`). */
  reset?: boolean
} = {}) {
  const count = Math.max(0, Math.floor(pills))
  return (
    <div
      data-slot="skeleton-filters"
      className={cn(
        "flex flex-wrap items-center gap-2",
        reset &&
          "sm:[@media_not_all_and_(max-height:500px)_and_(pointer:coarse)]:pr-22"
      )}
    >
      <Skeleton className="h-8 w-[312px] max-w-full max-sm:flex-1 pointer-coarse:h-10" />
      {count > 0 ? (
        <Skeleton className="h-8 w-20 sm:hidden pointer-coarse:h-10" />
      ) : null}
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          key={index}
          data-slot="skeleton-filter-pill"
          className="h-8 w-28 max-sm:hidden pointer-coarse:h-10"
        />
      ))}
    </div>
  )
}

/**
 * How a table draws below `sm` (every table is a phone list there): no
 * header, a "Sort" row under the filters when it has `sortOptions`, and rows
 * of `lines` text lines (a 20px title, then 16px lines, 4px apart, 10px
 * above and below). Without it, the list a table builds from its columns:
 * two lines, no Sort row.
 */
export type SkeletonPhoneList = {
  /** Text lines in each phone row (default 2). */
  lines?: number
  /** The table has a phone Sort select (`sortOptions`; default true). */
  sort?: boolean
}

/** A table still loading: its filter row, header, rows and pager. */
export function SkeletonTable({
  filters = true,
  rows = 6,
  rowHeight = "h-6",
  phoneList,
  pager = true,
}: {
  /** Filter row above the table: `true` for 2 pills, or a pill count. */
  filters?: boolean | number
  rows?: number
  /** The count and pager under the rows; off when every row fits one page. */
  pager?: boolean
  /** The content height inside each 44px row; two-line rows `h-9`. */
  rowHeight?: string
  /** The table's phone list shape (`mobileRow`, `sortOptions`); default: the one built from its columns. */
  phoneList?: SkeletonPhoneList
}) {
  const filterPills = typeof filters === "number" ? filters : filters ? 2 : null
  const phoneLines = Math.max(1, phoneList?.lines ?? 2)
  const phoneSort = phoneList ? (phoneList.sort ?? true) : false
  return (
    <div className="grid gap-2">
      {filterPills !== null || phoneSort ? (
        <div className={cn("grid gap-2", filterPills === null && "sm:hidden")}>
          {filterPills !== null ? (
            <SkeletonFilters pills={filterPills} />
          ) : null}
          {phoneSort ? (
            <div
              data-slot="skeleton-phone-sort"
              className="flex items-center gap-2 sm:hidden"
            >
              <Skeleton className="h-3 w-7" />
              <Skeleton className="h-8 w-40 pointer-coarse:h-10" />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="overflow-clip surface">
        <div className="h-9 border-b max-sm:hidden" />
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            // 44px with its hairline, as a table's row.
            className="flex min-h-11 items-center border-b px-4 pt-2.5 pb-[9px] last:border-b-0 max-sm:hidden"
          >
            <Skeleton className={cn("w-full", rowHeight)} />
          </div>
        ))}
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={`phone-${index}`}
            data-slot="skeleton-phone-row"
            // As the phone list's row: py-2.5, lines 4px apart, a hairline.
            className="grid gap-1 border-b px-4 py-2.5 last:border-b-0 sm:hidden"
          >
            {Array.from({ length: phoneLines }, (_, line) => (
              <div
                key={line}
                className={cn("flex items-center", line === 0 ? "h-5" : "h-4")}
              >
                <Skeleton
                  className={cn(line === 0 ? "h-3.5 w-1/2" : "h-3 w-4/5")}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
      {pager ? (
        <div className="@container/foot min-w-0">
          <div
            data-slot="table-foot"
            className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2 @[520px]/foot:grid @[520px]/foot:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @[520px]/foot:items-center"
          >
            <div className="flex min-w-0 items-center @[520px]/foot:col-start-1 @[520px]/foot:justify-self-start">
              <Skeleton className="h-4 w-24" />
            </div>
            <div className="flex shrink-0 items-center gap-1 @[520px]/foot:col-start-2 @[520px]/foot:justify-self-center">
              <Skeleton className="size-8 rounded-lg pointer-coarse:size-10" />
              <Skeleton className="h-8 w-24 rounded-lg pointer-coarse:h-10" />
              <Skeleton className="size-8 rounded-lg pointer-coarse:size-10" />
            </div>
            <div className="flex shrink-0 items-center @[520px]/foot:col-start-3 @[520px]/foot:justify-self-end">
              <Skeleton className="h-8 w-28 rounded-lg pointer-coarse:h-10" />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** A strip of four figures: one row, two by two on a phone. */
const STRIP = "h-34.25 rounded-xl sm:h-17"

/**
 * First-load skeletons, shaped like the screen they stand in for. Pass the
 * parts the screen really has, so nothing jumps when the data arrives:
 * every block has the final element's height (title 32px, controls 32px,
 * table header 36px, rows 44px, a facts strip 68px) and blocks are 24px
 * apart (16px on phones), as on a page. A dashboard passes its own blocks as `children`, in the
 * page's own grids and widgets (a KpiCard with a SkeletonFigure, a ChartCard
 * with a Skeleton), or as a SkeletonCard or SkeletonTable.
 */
export function PageSkeleton({
  header = true,
  back,
  meta = false,
  actions = false,
  freshness = false,
  filters,
  stats = false,
  rows = 6,
  rowHeight = "h-6",
  phoneList,
  variant = "list",
  delay = 150,
  children,
}: {
  /** A title block. Off when the page already rendered its PageHeader. */
  header?: boolean
  /** The "← Back to ..." link above the title (default: on for `detail`). */
  back?: boolean
  /** Status / tag meta badges beside the title (`PageHeader meta`). */
  meta?: boolean
  /** Action button(s) at the title row's right; 2+ wrap below the title on narrow pages like `PageHeader`. */
  actions?: boolean | number
  /** The live "updated ..." line under the title (`PageHeader freshness`). */
  freshness?: boolean
  /** A filter row (default: on for a `list` without `children`). Pass a number for the pill count. */
  filters?: boolean | number
  /** A strip of four figures. */
  stats?: boolean
  rows?: number
  /** The content height inside each 44px row; two-line rows `h-9`. */
  rowHeight?: string
  /** The list's `mobileRow` shape below `sm` (SkeletonTable `phoneList`). */
  phoneList?: SkeletonPhoneList
  /**
   * list: a table. detail: a facts strip plus a card. form: two-column
   * FormGrid of form cards. title: the title block only, for a route
   * group's loading.tsx, which stands in for every child route that has
   * none of its own and must not look like any one of them.
   */
  variant?: "list" | "detail" | "form" | "title"
  /**
   * CSS reveal delay in ms before fading in (default 150ms so warm/fast
   * navigations under 150ms never flash a skeleton frame). Pass `0` for
   * static showcase demos.
   */
  delay?: number
  /** The page's own blocks, instead of the variant's. */
  children?: React.ReactNode
}) {
  const showBack = back ?? variant === "detail"
  const actionCount =
    typeof actions === "number"
      ? Math.max(0, Math.floor(actions))
      : actions
        ? 1
        : 0
  const showFilters = filters ?? (variant === "list" && !children)
  const filterPills =
    typeof showFilters === "number" ? showFilters : showFilters ? 2 : null
  return (
    <PageSkeletonFrame variant={variant} delay={delay}>
      {header ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {showBack ? <Skeleton className="h-5 w-24" /> : null}
          {/* Mirrors PageHeader's grid: one action stays on the title line,
              while 2+ actions drop to row 3 below 56rem (@container/page)
              and meta badges wrap naturally beside the title. */}
          <div
            className={cn(
              "grid gap-x-3 gap-y-1 sm:gap-x-6",
              actionCount > 0
                ? "grid-cols-[minmax(0,1fr)_auto]"
                : "grid-cols-[minmax(0,1fr)]"
            )}
          >
            <div
              className={cn(
                "col-start-1 row-start-1 flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
              )}
            >
              <Skeleton
                className={cn(
                  "h-8 max-w-full min-w-0",
                  meta ? "w-56" : "w-full max-w-56"
                )}
              />
              {meta ? (
                <Skeleton
                  data-slot="skeleton-header-meta"
                  className="h-5 w-32 rounded-full"
                />
              ) : null}
            </div>
            {freshness ? (
              <div
                data-slot="skeleton-header-freshness"
                className="col-span-full row-start-2 -mt-0.5 flex min-h-6 items-center"
              >
                <Skeleton className="h-4 w-36" />
              </div>
            ) : null}
            {actionCount > 0 ? (
              <div
                data-slot="skeleton-header-actions"
                className={cn(
                  "col-start-2 row-start-1 flex min-h-8 max-w-full flex-wrap items-center justify-end gap-2 self-start",
                  actionCount >= 2 &&
                    "@max-[56rem]/page:col-span-2 @max-[56rem]/page:col-start-1 @max-[56rem]/page:row-start-4 @max-[56rem]/page:mt-2 @max-[56rem]/page:justify-start"
                )}
              >
                {Array.from({ length: actionCount }, (_, index) => (
                  <Skeleton
                    key={index}
                    className={cn(
                      "h-8 shrink-0",
                      actionCount === 1
                        ? "w-28"
                        : index === actionCount - 1
                          ? "w-20"
                          : "w-28"
                    )}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {stats ? <Skeleton className={STRIP} /> : null}
      {children ? (
        filterPills !== null ? (
          // A filter row stands 8px over what it filters.
          <div className="grid gap-2 *:min-w-0">
            <SkeletonFilters pills={filterPills} />
            <div className="grid gap-6 *:min-w-0">{children}</div>
          </div>
        ) : (
          children
        )
      ) : variant === "title" ? null : variant === "list" ? (
        <SkeletonTable
          filters={showFilters}
          rows={rows}
          rowHeight={rowHeight}
          phoneList={phoneList}
        />
      ) : variant === "detail" ? (
        <CardStack>
          {!stats ? <Skeleton className={STRIP} /> : null}
          <Skeleton className="h-64 rounded-xl" />
        </CardStack>
      ) : (
        <FormGrid
          left={
            <div className="grid gap-3 surface p-4">
              {Array.from({ length: Math.ceil(rows / 2) }, (_, index) => (
                <div key={index} className="grid gap-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ))}
            </div>
          }
          right={
            <div className="grid gap-3 surface p-4">
              {Array.from(
                { length: Math.max(1, Math.floor(rows / 2)) },
                (_, index) => (
                  <div key={index} className="grid gap-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                )
              )}
            </div>
          }
        />
      )}
      {variant === "form" ? (
        <div
          data-slot="form-bar-skeleton"
          className="flex h-14 items-center justify-between gap-3 border-t border-shell-line"
        >
          <Skeleton className="h-4 w-28" />
          <div className="ml-auto flex items-center gap-2">
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ) : null}
    </PageSkeletonFrame>
  )
}
