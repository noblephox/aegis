"use client"

import { useEffect, useRef } from "react"
import type { LucideIcon } from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { contentWidth } from "@/components/kit/cell-width"
import { LinkButton } from "@/components/kit/link-button"
import { RowMenu } from "@/components/kit/row-menu"

/** One action of a page (`PageHeader` `actions`). */
export type PageAction = {
  label: string
  icon: LucideIcon
  /** A page it opens (same-origin path). */
  href?: string
  onSelect?: () => unknown
  /** Running. The others that act wait until it is done. */
  busy?: boolean
  disabled?: boolean
  /** What the page is for (Edit, New item): filled, at the end of the others. */
  main?: boolean
  /** Takes something away, after a ConfirmDialog. */
  destructive?: boolean
}

/** The narrowest phone's content, 320px less the page's sides. */
const PHONE_ROW = 288
const GAP = 8

/** A button's width from its label: icon, gap, padding and border around it. */
const buttonWidth = (action: PageAction) =>
  (contentWidth(action.label, { size: 14, medium: true }) ?? 0) + 42

/**
 * What a phone keeps behind the dots, from the actions with the main one last:
 * nothing while there are two, or three that fit in one row; else all but the
 * main one and its safe neighbour. A menu never holds a single action, so of
 * three that do not fit only the main one stays.
 */
export function foldedActions(actions: readonly PageAction[]) {
  const others = actions.slice(0, -1)
  if (others.length < 2) return []
  if (others.length === 2) {
    const row = actions.reduce((sum, a) => sum + buttonWidth(a) + GAP, -GAP)
    return row <= PHONE_ROW ? [] : others
  }
  const second = others.findLast((a) => !a.destructive) ?? others.at(-1)
  return others.filter((action) => action !== second)
}

/**
 * The actions at the top of a page, each said once. On a phone the header folds
 * them by itself: the main action and one more stay, the rest go behind the dots
 * at the end, where a row has them too.
 */
export function PageActions({ actions }: { actions: readonly PageAction[] }) {
  const ordered = [
    ...actions.filter((action) => !action.main),
    ...actions.filter((action) => action.main),
  ]
  const folded = foldedActions(ordered)
  const running = ordered.some((action) => action.busy)
  const blocked = (action: PageAction) =>
    Boolean(action.disabled || (running && !action.busy && !action.href))
  return (
    <>
      {ordered.map((action, at) => {
        const Icon = action.icon
        const shared = {
          variant: action.main
            ? ("default" as const)
            : action.destructive
              ? ("destructive" as const)
              : ("outline" as const),
          className: folded.includes(action) ? "max-sm:hidden" : undefined,
        }
        return action.href !== undefined && !action.disabled ? (
          <LinkButton key={at} href={action.href} {...shared}>
            <Icon data-icon="inline-start" aria-hidden />
            {action.label}
          </LinkButton>
        ) : (
          <ActionButton
            key={at}
            type="button"
            icon={<Icon />}
            busy={action.busy}
            disabled={blocked(action)}
            onClick={() => action.onSelect?.()}
            {...shared}
          >
            {action.label}
          </ActionButton>
        )
      })}
      {folded.length > 0 ? (
        <RowMenu
          label="More actions"
          size="icon"
          variant="outline"
          className="sm:hidden"
          busy={folded.some((action) => action.busy)}
          items={folded.map((action) => ({
            label: action.label,
            icon: action.icon,
            href: action.href,
            onSelect: action.onSelect,
            disabled: Boolean(blocked(action) || action.busy),
            destructive: action.destructive ? ("dialog" as const) : undefined,
          }))}
        />
      ) : null}
    </>
  )
}

/**
 * Keeps where the actions stood at first, until the row's width or the title
 * (`name`) changes: a button whose word changes (Pause, Resume) or a badge
 * beside the title never sends them to another line.
 */
export function TitleRow({
  name,
  className,
  children,
}: {
  name?: string
  className?: string
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = ref.current
    if (!row || typeof ResizeObserver === "undefined") return
    let width = -1
    const keep = () => {
      const [title, actions] = Array.from(row.children) as HTMLElement[]
      delete row.dataset.actions
      row.dataset.actions =
        actions.offsetTop > title.offsetTop + 8 ? "below" : "beside"
    }
    const watch = new ResizeObserver(() => {
      if (row.clientWidth === width) return
      width = row.clientWidth
      keep()
    })
    watch.observe(row)
    return () => watch.disconnect()
  }, [name])
  return (
    <div ref={ref} data-slot="title-row" className={className}>
      {children}
    </div>
  )
}
