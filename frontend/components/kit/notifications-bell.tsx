"use client"

import { useRef, useState } from "react"
import { usePathname } from "next/navigation"
import {
  ArrowRightIcon,
  BellDotIcon,
  BellIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  OctagonXIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { FadeScroll } from "@/components/kit/capped-list"
import { cutTextTitles, titleWhenCut } from "@/components/kit/cut-text"
import { LinkButton } from "@/components/kit/link-button"
import { LoadingGate } from "@/components/kit/loading-gate"
import { RowLink } from "@/components/kit/row-link"
import { TONE_CLASS, type Tone } from "@/components/kit/status-badge"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { ago, fullStamp, inSentence, num } from "@/lib/format"
import { MIN_ACTION_MS, withMinDuration } from "@/lib/min-duration"
import { safeHref } from "@/lib/safe-href"
import { dismissShellOverlays } from "@/lib/shortcuts"
import { cn } from "@/lib/utils"

export type Notification = {
  id: string | number
  /** One line, clamped to three. */
  title: string
  /** A detail line under the title, muted, clamped to two. */
  body?: string
  read: boolean
  /** ISO time, leading the detail line; shown as "4m ago" when the bell has `now`, else a UTC stamp. */
  at?: string
  tone?: Tone
  icon?: LucideIcon
  /** Where the change is: the whole row opens it. Same-origin paths only
   *  (`safeHref`); any other href leaves the row unlinked. */
  href?: string
  /** The verb in the link's name, "Open item: <title>"; default "Open". */
  hrefLabel?: string
}

const TONE_ICON: Record<Exclude<Tone, "neutral">, LucideIcon> = {
  danger: OctagonXIcon,
  warn: TriangleAlertIcon,
  ok: CircleCheckIcon,
  info: InfoIcon,
}

function focusPopoverFallback(popover: HTMLElement | null) {
  if (!popover) return
  const target =
    popover.querySelector<HTMLElement>('[data-slot="fade-scroll"][tabindex]') ??
    popover.querySelector<HTMLElement>(
      '[data-slot="fade-scroll"] [data-row-link]'
    ) ??
    popover.querySelector<HTMLElement>("[data-bell-all]") ??
    popover.querySelector<HTMLElement>(
      '[data-slot="fade-scroll"] [data-mark-toggle]:not([disabled]):not([aria-disabled="true"])'
    ) ??
    popover
  target.focus({ preventScroll: true })
}

/**
 * The header bell: an unread dot on the icon, and a popover with the latest
 * notifications, unread first. A row with an `href` opens it as a whole
 * (RowLink), and opening an unread row marks it read (`onMarkRead(item,
 * true)`; `markReadOnOpen={false}` leaves it to the tick). Each row's tick
 * and "Mark all read" set it by hand. Props-driven: the
 * panel fetches `items` (e.g. on `onOpenChange(true)`) and owns read state.
 */
export function NotificationsBell({
  items,
  unread,
  error,
  onRetry,
  onMarkRead,
  markUnread = true,
  markReadOnOpen = true,
  onMarkAllRead,
  onOpenChange,
  allHref,
  allLabel = "All notifications",
  label = "Notifications",
  empty = "Nothing yet.",
  now,
}: {
  /** null while the first load runs, and when it failed (`error`). */
  items: readonly Notification[] | null
  unread: number
  /** Why there is no list; shown, with Retry, while `items` is null or empty. */
  error?: string | null
  onRetry?: () => Promise<unknown> | void
  onMarkRead?: (item: Notification, read: boolean) => Promise<void> | void
  /**
   * Offer "Mark unread" on read rows (default). False when the backend can
   * only mark read: read rows then show no button.
   */
  markUnread?: boolean
  /**
   * Following an unread row's link marks it read (default): whoever opened
   * it has seen it. False when only the tick should clear it.
   */
  markReadOnOpen?: boolean
  onMarkAllRead?: () => Promise<void> | void
  onOpenChange?: (open: boolean) => void
  /** The full list's page. */
  allHref?: string
  allLabel?: string
  /** The bell's noun ("Updates", "Alerts"). */
  label?: string
  empty?: React.ReactNode
  /** The wall clock (useLive / a poll's time) for relative times; never Date.now() in render. */
  now?: string | number | null
}) {
  const pathname = usePathname()
  const prevPathRef = useRef(pathname)
  useIsomorphicLayoutEffect(() => {
    if (prevPathRef.current === pathname) return
    prevPathRef.current = pathname
    if (pathname !== null) dismissShellOverlays("route")
  }, [pathname])
  const failed = Boolean(error) && !items?.length
  const [open, setOpen] = useState(false)
  const [markingAll, setMarkingAll] = useState(false)
  const [pendingIds, setPendingIds] = useState<ReadonlySet<Notification["id"]>>(
    () => new Set()
  )
  const popoverRef = useRef<HTMLDivElement>(null)
  const markAllRef = useRef<HTMLButtonElement>(null)
  const unreadRef = useRef(unread)
  const openRef = useRef(open)
  const markAllHadFocusRef = useRef(false)
  const retryHadFocusRef = useRef(false)
  const focusedRowIdRef = useRef<Notification["id"] | null>(null)
  // Only animate the unread dot when transitioning 0 -> >0 after initial mount
  // so SSR / hard reloads with existing unread items never pop on paint.
  const [prevUnread, setPrevUnread] = useState(unread)
  const [animateDot, setAnimateDot] = useState(false)
  if (unread !== prevUnread) {
    setPrevUnread(unread)
    setAnimateDot(prevUnread === 0 && unread > 0)
  }
  useIsomorphicLayoutEffect(() => {
    unreadRef.current = unread
    openRef.current = open
    if (!open) {
      markAllHadFocusRef.current = false
      retryHadFocusRef.current = false
      focusedRowIdRef.current = null
      return
    }
    const popover = popoverRef.current
    if (!popover) return
    if (!failed && retryHadFocusRef.current) {
      retryHadFocusRef.current = false
      if (!popover.contains(document.activeElement))
        focusPopoverFallback(popover)
    }
    if (!unread && !markingAll && markAllHadFocusRef.current) {
      markAllHadFocusRef.current = false
      if (
        document.activeElement === markAllRef.current ||
        !popover.contains(document.activeElement)
      ) {
        focusPopoverFallback(popover)
      }
    }
    const rowId = focusedRowIdRef.current
    if (rowId !== null && !popover.contains(document.activeElement)) {
      const row = Array.from(
        popover.querySelectorAll<HTMLElement>("li[data-id]")
      ).find((el) => el.getAttribute("data-id") === String(rowId))
      const btn = row?.querySelector<HTMLElement>("[data-mark-toggle]")
      if (btn) btn.focus({ preventScroll: true })
      else {
        focusedRowIdRef.current = null
        focusPopoverFallback(popover)
      }
    }
  }, [open, unread, failed, markingAll, items, pendingIds, onOpenChange])
  const change = (next: boolean) => {
    setOpen(next)
    onOpenChange?.(next)
  }
  const handleMarkAllRead = async () => {
    if (!onMarkAllRead || markingAll || !unread) return
    setMarkingAll(true)
    try {
      await withMinDuration(() => onMarkAllRead(), MIN_ACTION_MS)
    } catch {
      // Caller owns error reporting; avoid unhandled rejections while cleaning up busy state.
    } finally {
      if (
        openRef.current &&
        unreadRef.current === 0 &&
        document.activeElement === markAllRef.current
      ) {
        markAllHadFocusRef.current = false
        focusPopoverFallback(popoverRef.current)
      }
      setMarkingAll(false)
    }
  }
  const handleMarkRead = async (item: Notification, read: boolean) => {
    if (!onMarkRead || markingAll || pendingIds.has(item.id)) return
    setPendingIds((prev) => new Set(prev).add(item.id))
    try {
      await withMinDuration(() => onMarkRead(item, read), MIN_ACTION_MS)
    } catch {
      // Caller owns error reporting; avoid unhandled rejections while cleaning up busy state.
    } finally {
      setPendingIds((prev) => {
        if (!prev.has(item.id)) return prev
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }
  // Unread first, then the caller's order (newest first) inside each.
  const sorted = items
    ? items.toSorted((a, b) => Number(a.read) - Number(b.read))
    : null
  // The list says that there is nothing (or why it failed); the head does not
  // say it again.
  const nothing = !unread && (failed || sorted?.length === 0)
  const state = unread
    ? `: ${num(unread)} unread`
    : failed
      ? ": could not be loaded"
      : items
        ? ": nothing unread"
        : ""
  const safeAllHref = safeHref(allHref)

  return (
    <Popover open={open} onOpenChange={change}>
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="relative"
                  aria-label={`${label}${state}`}
                />
              }
            />
          }
        >
          <BellIcon aria-hidden />
          {/* The unread dot (ink: an accent would read as a status), inside the button's edge; the count
            is in the label and the panel. */}
          {unread ? (
            <span
              aria-hidden
              className={cn(
                "absolute top-1.5 right-1.5 size-2 rounded-full bg-foreground ring-2 ring-(--surface)",
                animateDot &&
                  "animate-in duration-150 ease-out fade-in-0 zoom-in-50"
              )}
            />
          ) : null}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          {failed ? `${label}${state}` : label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        ref={popoverRef}
        align="end"
        aria-label={label}
        collisionPadding={16}
        onPointerDown={(event) => {
          const target = event.target as HTMLElement
          if (!target.closest("[data-mark-toggle]"))
            focusedRowIdRef.current = null
          if (!markAllRef.current?.contains(target))
            markAllHadFocusRef.current = false
        }}
        className="w-[min(24rem,calc(100vw-2rem))] gap-0 overflow-clip p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b p-3">
          <div className="flex min-w-0 items-center gap-2">
            <p className="text-sm font-medium">{label}</p>
            {unread > 0 ? (
              <span className="inline-flex h-5 items-center justify-center rounded-full border border-pill-line bg-pill bg-clip-border px-1.5 py-0.5 text-xs leading-none font-medium text-foreground tabular-nums">
                {num(unread)}
                <span className="sr-only"> unread</span>
              </span>
            ) : sorted?.length ? (
              <span className="text-xs text-muted-foreground">All read</span>
            ) : null}
          </div>
          {onMarkAllRead ? (
            <Button
              ref={markAllRef}
              variant="outline"
              // Unseen, unread and out of Tab, but the head keeps its height.
              className={cn(nothing && "invisible")}
              onClick={() => void handleMarkAllRead()}
              onFocus={() => {
                markAllHadFocusRef.current = true
              }}
              onBlur={(event) => {
                if (event.relatedTarget) markAllHadFocusRef.current = false
              }}
              disabled={!unread || markingAll}
              focusableWhenDisabled={markingAll}
              aria-busy={markingAll || undefined}
            >
              {markingAll ? (
                <Spinner data-icon="inline-start" aria-hidden />
              ) : (
                <CheckCheckIcon data-icon="inline-start" aria-hidden />
              )}
              Mark all read
            </Button>
          ) : null}
        </div>
        {/* Bounded, focusable, named. */}
        <FadeScroll
          contain
          label={`Latest ${inSentence(label)}`}
          className={cn(
            "max-h-[min(26rem,60dvh)] min-w-0 rounded-none",
            sorted === null && !failed && "min-h-48"
          )}
        >
          <LoadingGate
            loading={sorted === null && !failed}
            delayMs={150}
            minVisibleMs={350}
            fadeOutMs={150}
            fallback={
              <div
                className="grid gap-2 p-3"
                role="status"
                aria-busy="true"
                aria-label={`Loading ${inSentence(label)}...`}
              >
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-14 w-full" />
                ))}
              </div>
            }
          >
            {failed ? (
              <div
                role="alert"
                className="grid justify-items-start gap-2 p-3"
                onFocus={() => {
                  retryHadFocusRef.current = true
                }}
                onBlur={(event) => {
                  if (event.relatedTarget) retryHadFocusRef.current = false
                }}
              >
                <p className="flex items-start gap-2 text-sm text-danger-fg">
                  <CircleAlertIcon
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden
                  />
                  {error}
                </p>
                {onRetry ? (
                  <ActionButton
                    variant="outline"
                    icon={<RefreshCwIcon />}
                    onAction={onRetry}
                  >
                    Retry
                  </ActionButton>
                ) : null}
              </div>
            ) : sorted === null ? null : !sorted.length ? (
              <div className="px-3 py-6 text-sm text-muted-foreground">
                {empty}
              </div>
            ) : (
              <ul
                {...cutTextTitles}
                className="divide-y"
                onClick={(event) => {
                  const target = event.target as HTMLElement
                  const link = target.closest("[data-row-link]")
                  if (!link) return
                  // Opening an unread row (here or in a new tab) reads it;
                  // PopoverContent closes the panel on plain same-tab clicks.
                  const id = link.closest("li")?.getAttribute("data-id")
                  const item = sorted.find((each) => String(each.id) === id)
                  if (markReadOnOpen && onMarkRead && item && !item.read)
                    void Promise.resolve(onMarkRead(item, true)).catch(() => {})
                }}
              >
                {sorted.map((item) => {
                  const isUnread = !item.read
                  const tone =
                    item.tone && item.tone !== "neutral" ? item.tone : null
                  const Icon = item.icon ?? (tone ? TONE_ICON[tone] : BellIcon)
                  const href = safeHref(item.href)
                  const time = item.at ? (
                    <time
                      dateTime={item.at}
                      title={fullStamp(item.at)}
                      className="tabular-nums"
                    >
                      {now ? ago(item.at, now) : fullStamp(item.at, "minute")}
                    </time>
                  ) : null
                  const isPending = pendingIds.has(item.id)
                  return (
                    <li
                      key={item.id}
                      data-id={String(item.id)}
                      data-unread={isUnread ? "true" : undefined}
                      className={cn(
                        "flex items-start gap-2.5 px-3 py-2.5 transition-colors duration-150",
                        // Unread rows are not tinted: the dot, the bold title
                        // and the coloured icon mark them.
                        href && "row-host"
                      )}
                    >
                      {href ? (
                        <RowLink
                          href={href}
                          label={`${item.hrefLabel ?? "Open"}: ${item.title}`}
                        />
                      ) : null}
                      <span
                        aria-hidden
                        data-slot="notification-icon"
                        className={cn(
                          "flex size-6 shrink-0 items-center justify-center rounded-full border transition-colors duration-150",
                          TONE_CLASS[isUnread && tone ? tone : "neutral"]
                        )}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      {/* 2px down: the title's 20px line is centred on the 24px icon and tick. */}
                      <div className="grid min-w-0 flex-1 justify-items-start gap-1 pt-0.5">
                        <div className="flex w-full min-w-0 items-start gap-1.5">
                          {isUnread ? (
                            <span
                              aria-hidden
                              className="mt-1.75 size-1.5 shrink-0 rounded-full bg-foreground"
                            />
                          ) : null}
                          <p
                            data-cut-text={item.title}
                            onPointerEnter={(e) => {
                              const el = e.currentTarget
                              if (el.scrollHeight > el.clientHeight + 2) {
                                el.title = item.title
                              } else {
                                el.removeAttribute("title")
                              }
                            }}
                            className={cn(
                              "line-clamp-3 min-w-0 text-sm leading-5 [overflow-wrap:anywhere]",
                              isUnread ? "font-medium" : "text-muted-foreground"
                            )}
                          >
                            {isUnread ? (
                              <span className="sr-only">Unread: </span>
                            ) : null}
                            {item.title}
                          </p>
                        </div>
                        {time || item.body ? (
                          <p
                            data-cut-text={item.body}
                            onPointerEnter={
                              item.body ? titleWhenCut(item.body) : undefined
                            }
                            className="line-clamp-2 text-xs [overflow-wrap:anywhere] text-muted-foreground"
                          >
                            {time}
                            {time && item.body ? " · " : null}
                            {item.body}
                          </p>
                        ) : null}
                      </div>
                      {onMarkRead && (isUnread || markUnread) ? (
                        <Tooltip>
                          <TooltipTrigger
                            closeOnClick={false}
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                // Level with the title's first line; pull right so icon aligns to 12px inset.
                                className="-my-0.5 -mr-1.5 shrink-0 text-muted-foreground"
                                data-mark-read={isUnread ? "" : undefined}
                                data-mark-toggle=""
                                disabled={isPending || markingAll}
                                focusableWhenDisabled
                                aria-busy={isPending || undefined}
                                onFocus={() => {
                                  focusedRowIdRef.current = item.id
                                }}
                                onBlur={(event) => {
                                  if (event.relatedTarget)
                                    focusedRowIdRef.current = null
                                }}
                                onClick={(event) => {
                                  // A read row loses its button when unread can't
                                  // be set back: hand focus to the next unread
                                  // row's button, else inside the popover.
                                  if (isUnread && !markUnread) {
                                    focusedRowIdRef.current = null
                                    const list =
                                      event.currentTarget.closest("ul")
                                    const others = Array.from(
                                      list?.querySelectorAll<HTMLElement>(
                                        "[data-mark-read]"
                                      ) ?? []
                                    ).filter((el) => el !== event.currentTarget)
                                    if (others[0]) others[0].focus()
                                    else
                                      focusPopoverFallback(popoverRef.current)
                                  }
                                  void handleMarkRead(item, isUnread)
                                }}
                                aria-label={
                                  isUnread ? "Mark read" : "Mark unread"
                                }
                              />
                            }
                          >
                            {isPending ? (
                              <Spinner className="size-3.5" aria-hidden />
                            ) : isUnread ? (
                              <CheckIcon aria-hidden />
                            ) : (
                              <BellDotIcon aria-hidden />
                            )}
                          </TooltipTrigger>
                          <TooltipContent>
                            {isUnread ? "Mark read" : "Mark unread"}
                          </TooltipContent>
                        </Tooltip>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </LoadingGate>
        </FadeScroll>
        {safeAllHref ? (
          <div className="border-t bg-overlay-band p-3">
            <LinkButton
              href={safeAllHref}
              variant="outline"
              data-bell-all=""
              className="w-full justify-center"
            >
              {allLabel}
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </LinkButton>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
