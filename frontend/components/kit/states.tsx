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
        "in-[td,.surface,[data-slot=card]]:border-0 in-[td,.surface,[data-slot=card]]:not-in-data-[slot=card-content]:p-4 in-data-[slot=card-content]:p-0 in-data-[slot=card]:in-data-[slot=card-content]:p-0",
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
                ? "text-2xl leading-8 font-semibold tracking-tight outline-none"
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
          "flex min-h-12 items-start gap-2 rounded-xl border border-danger-edge bg-danger-bg px-4 py-3",
          className
        )}
      >
        <CircleAlertIcon
          className="mt-0.5 size-4 shrink-0 text-danger-fg"
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-sm leading-5 text-pretty break-words">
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
          <div className="-my-1 flex shrink-0 items-center gap-2 self-center">
            {control}
          </div>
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
            <p className="text-sm leading-5 font-medium text-danger-fg">{heading}</p>
            <p className="text-sm leading-5 text-pretty break-words text-foreground">{text}</p>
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
          <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:pl-6">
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
        "flex items-center gap-2 py-6 text-sm text-muted-foreground in-data-[slot=card-content]:py-2",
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
      className="flex h-28 items-center justify-center surface p-4 text-center text-sm text-muted-foreground in-[.surface,[data-slot=card]]:bg-transparent in-[.surface,[data-slot=card]]:shadow-none in-[.surface,[data-slot=card]]:ring-0 in-data-[slot=card-content]:p-0 in-[td,[data-table-home]]:contents"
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
    <div
      className={cn(
        "relative overflow-clip rounded-lg border border-border bg-control-readonly transition-[border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] has-[>pre:focus-visible]:border-ring has-[>pre:focus-visible]:ring-3 has-[>pre:focus-visible]:ring-halo",
        className
      )}
    >
      <pre
        data-slot="error-block-content"
        tabIndex={0}
        role="region"
        aria-label={label}
        translate="no"
        className="max-h-56 overflow-auto rounded-[inherit] p-3 pr-10 font-mono text-xs leading-5 break-words whitespace-pre-wrap outline-none supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(4)]"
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
          <Skeleton className="h-6 w-2/5 shrink-0" />
          <Skeleton className="min-h-0 w-full flex-1" />
        </>
      )}
    </div>
  )
}

/**
 * The filter row above a list: calm search bar plus, when filters exist, one
 * quiet filter-group placeholder instead of per-pill / Columns button noise.
 */
export function SkeletonFilters({
  pills = 2,
}: {
  /** Number of filter pills beside the search box (0 = search-only; >0 renders one calm filter bar). */
  pills?: number
  /** @deprecated Reset now flows via CSS `order` in `FilterBar`; kept for compatibility. */
  reset?: boolean
} = {}) {
  const count = Math.max(0, Math.floor(pills))
  const barWidth =
    count >= 5
      ? "w-[42rem]"
      : count === 4
        ? "w-104"
        : count === 3
          ? "w-72"
          : "w-44"
  return (
    <div
      data-slot="skeleton-filters"
      className="flex flex-wrap items-center gap-2"
    >
      <Skeleton className="h-8 w-[312px] max-w-full min-w-0 rounded-lg max-sm:w-auto max-sm:flex-1 pointer-coarse:h-10 [@media(max-height:500px)_and_(pointer:coarse)]:w-auto [@media(max-height:500px)_and_(pointer:coarse)]:flex-1" />
      {count > 0 ? (
        <Skeleton
          data-slot="skeleton-filter-pill"
          className={cn(
            "h-8 max-w-full rounded-lg max-sm:w-20 pointer-coarse:h-10 [@media(max-height:500px)_and_(pointer:coarse)]:w-20",
            barWidth
          )}
        />
      ) : null}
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
  /** Optional mobile row height utility when a 2-line skeleton stands in for taller multi-line phone rows. */
  rowHeight?: string
}

/** A table still loading: its filter row, header, rows and pager. */
export function SkeletonTable({
  filters = true,
  rows = 6,
  rowHeight = "h-6",
  density = "default",
  phoneList,
  phoneSort: phoneSortProp,
  pager = true,
  showPageSize = true,
}: {
  /** Filter row above the table: `true` for 2 pills, or a pill count. */
  filters?: boolean | number
  rows?: number
  /** The count and pager under the rows; off when every row fits one page. */
  pager?: boolean
  /** Whether the footer includes the `PageSizeSelect` skeleton (default `true`). */
  showPageSize?: boolean
  /** The content height inside each 44px row; two-line rows `h-9`. */
  rowHeight?: string
  /** Row density matching `DataTable` / `ListTable` (`"default"` 44px rows / 36px head, `"compact"` 36px rows / 32px head). */
  density?: "default" | "compact"
  /** The table's phone list shape (`mobileRow`, `sortOptions`); default: the one built from its columns. */
  phoneList?: SkeletonPhoneList
  /** Override whether the mobile Sort select skeleton is shown (defaults to `phoneList?.sort ?? Boolean(phoneList)`). */
  phoneSort?: boolean
}) {
  const filterPills = typeof filters === "number" ? filters : filters ? 2 : null
  const requestedPhoneLines = Math.max(1, phoneList?.lines ?? 2)
  const phoneLines = Math.min(2, requestedPhoneLines)
  const phoneSort =
    phoneSortProp ?? (phoneList ? (phoneList.sort ?? true) : false)
  const phoneRowHeight =
    phoneList?.rowHeight ?? (requestedPhoneLines >= 3 ? "min-h-19" : undefined)
  const compact = density === "compact"
  void showPageSize
  return (
    <div
      data-slot="data-table"
      data-density={compact ? "compact" : undefined}
      className="grid gap-2"
    >
      {filterPills !== null || phoneSort ? (
        <div className={cn("grid gap-2", filterPills === null && "sm:hidden")}>
          {filterPills !== null ? (
            <SkeletonFilters pills={filterPills} />
          ) : null}
          {phoneSort ? (
            <div
              aria-hidden="true"
              className="h-8 sm:hidden pointer-coarse:h-10"
            />
          ) : null}
        </div>
      ) : null}
      <div className={cn("overflow-clip surface", compact && "table-dense")}>
        <div
          className={cn(
            "border-b max-sm:hidden pointer-coarse:h-10",
            compact ? "h-8" : "h-9"
          )}
        />
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            // 44px regular / 36px compact with its hairline, as a table's row.
            className={cn(
              "flex items-center border-b px-4 pt-[var(--row-pad-top,var(--row-pad-y))] pb-[var(--row-pad-bottom,var(--row-pad-y))] last:border-b-0 max-sm:hidden",
              compact ? "min-h-9" : "min-h-11"
            )}
          >
            <Skeleton className={cn("w-full", rowHeight)} />
          </div>
        ))}
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={`phone-${index}`}
            data-slot="skeleton-phone-row"
            // As the phone list's row: py-2.5 (py-2 compact), lines 4px apart, a hairline.
            className={cn(
              "grid content-start gap-1 border-b px-4 last:border-b-0 sm:hidden",
              compact ? "py-2" : "py-2.5",
              phoneRowHeight
            )}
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
        <div
          data-slot="table-foot"
          aria-hidden="true"
          className="min-h-8 pointer-coarse:min-h-10"
        />
      ) : null}
    </div>
  )
}

/** A strip of four figures: one row, two by two on a phone. */
const STRIP = "h-32.25 rounded-xl sm:h-34.25 @[51rem]/page:h-17"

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
  density = "default",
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
  /** Table row density when `variant="list"` (`"default"` 44px or `"compact"` 36px). */
  density?: "default" | "compact"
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
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 pointer-coarse:gap-4">
          {showBack ? <Skeleton className="h-5 w-24" /> : null}
          {/* Mirrors PageHeader's conditional flow rows: one action stays on
              the title line, while 2+ actions drop to the bottom row below
              56rem (@container/page), or a single action beside meta below
              28rem, without leaving phantom row gutters or an empty col-2
              track. */}
          <div
            className={cn(
              "grid gap-x-3 gap-y-1 sm:gap-x-6",
              actionCount > 0
                ? cn(
                    "grid-cols-[minmax(0,1fr)_auto]",
                    actionCount >= 2 &&
                      "@max-[56rem]/page:grid-cols-[minmax(0,1fr)]",
                    meta && "@max-[28rem]/page:grid-cols-[minmax(0,1fr)]"
                  )
                : "grid-cols-[minmax(0,1fr)]"
            )}
          >
            <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Skeleton
                className={cn(
                  "h-8 max-w-full min-w-0",
                  meta ? "w-44 sm:w-56" : "w-full max-w-56"
                )}
              />
              {meta ? (
                <Skeleton
                  data-slot="skeleton-header-meta"
                  className="h-6 w-32 rounded-full"
                />
              ) : null}
            </div>
            {actionCount > 0 ? (
              <div
                data-slot="skeleton-header-actions"
                className={cn(
                  "flex min-h-8 max-w-full flex-wrap items-center justify-end gap-2 self-start",
                  actionCount >= 2 &&
                    "@max-[56rem]/page:order-last @max-[56rem]/page:mt-2 @max-[56rem]/page:justify-start",
                  meta &&
                    "@max-[28rem]/page:order-last @max-[28rem]/page:mt-2 @max-[28rem]/page:justify-start"
                )}
              >
                <Skeleton className="h-8 w-28 shrink-0 rounded-lg" />
              </div>
            ) : null}
            {freshness ? (
              <div
                data-slot="skeleton-header-freshness"
                className="col-span-full flex min-h-7 items-center"
              >
                <Skeleton className="h-4 w-36" />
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
            <div className="grid gap-4 *:min-w-0 sm:gap-6">{children}</div>
          </div>
        ) : (
          children
        )
      ) : variant === "title" ? null : variant === "list" ? (
        <SkeletonTable
          filters={showFilters}
          rows={rows}
          rowHeight={rowHeight}
          density={density}
          phoneList={phoneList}
        />
      ) : variant === "detail" ? (
        <CardStack>
          {!stats ? <Skeleton className={STRIP} /> : null}
          <Skeleton className="h-64 rounded-xl" />
        </CardStack>
      ) : (
        <FormGrid
          left={<SkeletonCard className="h-64" />}
          right={<SkeletonCard className="h-64" />}
        />
      )}
      {variant === "form" ? (
        <div
          data-slot="form-bar-skeleton"
          aria-hidden="true"
          className="min-h-(--shell-foot-h) border-t border-shell-line"
        />
      ) : null}
    </PageSkeletonFrame>
  )
}
