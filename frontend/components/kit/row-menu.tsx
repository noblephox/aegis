"use client"

import { Fragment, useContext, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ListChecksIcon, type LucideIcon } from "lucide-react"

import { formBarPadding } from "@/components/kit/form-bar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { RowSelectContext } from "@/components/kit/row-select"
import { toastUndo } from "@/components/kit/undo-toast"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { MoreIcon } from "@/components/ui/more-icon"
import { Spinner } from "@/components/ui/spinner"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useMenuPoint, type MenuPoint } from "@/hooks/use-menu-point"
import { useMinimumBusy } from "@/hooks/use-pending-phase"
import { withMinDuration } from "@/lib/min-duration"
import { inSentence } from "@/lib/format"
import { cn } from "@/lib/utils"
import { safeHref } from "@/lib/safe-href"

export type RowMenuItem = {
  label: string
  icon?: LucideIcon
  /** Shown right-aligned: "⌘D", "⌥↑". */
  shortcut?: string
  disabled?: boolean
  /** One muted line under the label: why it is disabled ("Archived: nothing
   *  to run"). Read with the item. */
  hint?: string
  /** Navigation item: rendered as a link. Same-origin paths only
   *  (`safeHref`); any other href renders a disabled item. */
  href?: string
  /**
   * The action. One that waits for the backend returns its promise
   * (`() => mute(id)`, not `() => void mute(id)`, which lint refuses): the menu
   * then shows a spinner in place of the dots until it settles, a destructive
   * item's Undo toast waits for it, and a rejection shows an error toast.
   */
  onSelect?: () => unknown
  /**
   * Destructive items (Delete, Reset item) are moved after a separator at
   * the end, styled red, and must say how to undo: after onSelect an Undo
   * toast shows `title` ("Archived invoice 2041") and calls this item's own `onUndo`. Make it restore
   * exactly what this item removed (e.g. re-insert that line at its position),
   * not a generic "undo last edit": the toast outlives later edits, and a blind undo would
   * revert whatever was done last instead.
   *
   * `"dialog"`: destructive, but a ConfirmDialog follows; placed and styled
   * the same, no toast here: the dialog's confirm raises the Undo toast.
   * Labels never end in "..." (docs/DESIGN_GUIDELINES.md §8).
   */
  destructive?: { title: string; onUndo: () => void | Promise<void> } | "dialog"
  /** Start a new group above this item. */
  separatorBefore?: boolean
}

/** Where a right-click asked for a row's menu, by the menu's button: from
 *  `rowMenuOpeners` on the row to the `RowMenu` in it. */
const pointers = new WeakMap<Element, MenuPoint>()

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  !!value &&
  (typeof value === "object" || typeof value === "function") &&
  typeof (value as { then?: unknown }).then === "function"

/**
 * Runs an item: its action, then (destructive) the Undo toast or (failure) an
 * error toast. Returns the wait when there is one.
 */
function runItem(item: RowMenuItem): Promise<void> | undefined {
  const done = () => {
    if (item.destructive && item.destructive !== "dialog")
      // Brief: a menu action is usually undoable elsewhere too (⌘Z, the save bar).
      toastUndo({
        title: item.destructive.title,
        onUndo: item.destructive.onUndo,
        timeout: 4000,
      })
  }
  const failed = () => {
    toast.add({
      title: `Could not ${inSentence(item.label)}`,
      description: item.destructive
        ? "Nothing to undo. Try again, or reload to see where it stands."
        : "Try again, or reload to see where it stands.",
      type: "error",
    })
  }
  let result: unknown
  try {
    result = item.onSelect?.()
  } catch {
    failed()
    return
  }
  // Only a promise waits: a plain handler's toast shows at once, as before.
  if (isThenable(result)) {
    const running = result
    return withMinDuration(async () => {
      await running
    }).then(done, failed)
  }
  done()
}

/**
 * The "⋯" row menu (docs/DESIGN_GUIDELINES.md §6: not ☰, which means navigation). Items in the
 * order given, destructive ones last after a separator, each destructive
 * item followed by an Undo toast. Controlled `open` lets a row open it: at the
 * pointer on a right-click, under the button on Shift+F10 (`rowMenuOpeners`).
 *
 * A menu of one is not a menu: with a single item (no heading, not opened from
 * the row) RowMenu renders that action as a button instead. In a page header
 * (`size="icon"`) it is labelled; in a row it is an icon button named by the
 * item, with a tooltip.
 *
 * In a selectable table the kit adds "Select" after the safe items: it enters
 * Select Mode with that row ticked. Don't write one yourself.
 *
 *   <RowMenu label="Actions for invoice 2041" items={[
 *     { label: "Duplicate", icon: CopyIcon, onSelect: ... },
 *     { label: "Edit", href: `/invoices/${id}/edit` },
 *     { label: "Delete", icon: Trash2Icon, shortcut: "⌘⌫", onSelect: () => archive(id),
 *       destructive: { title: "Archived invoice 2041", onUndo: () => restore(id) } },
 *   ]} />
 */
export function RowMenu({
  label,
  items,
  heading,
  open,
  onOpenChange,
  align = "end",
  size = "icon-sm",
  variant = "ghost",
  busy = false,
  className,
}: {
  /** Accessible name of the trigger: "Actions for invoice 2041". */
  label: string
  items: RowMenuItem[]
  /** Optional group label at the top (e.g. the record id). */
  heading?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  align?: "start" | "center" | "end"
  /**
   * `icon-sm`/ghost in a table row. In a page header next to other buttons,
   * match them: `size="icon"` and `variant="outline"` (docs/DESIGN_GUIDELINES.md §3).
   */
  size?: "icon-xs" | "icon-sm" | "icon"
  variant?: "ghost" | "outline"
  /** An action started elsewhere is running on this row. The menu's own ones
   *  need nothing: an `onSelect` that returns its promise is enough. */
  busy?: boolean
  className?: string
}) {
  const selectRow = useContext(RowSelectContext)
  const [working, setWorking] = useState(0)
  const running = useMinimumBusy(busy || working > 0)
  const run = (item: RowMenuItem) => {
    const wait = runItem(item)
    if (!wait) return
    setWorking((n) => n + 1)
    void wait.then(() => setWorking((n) => n - 1))
  }
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  // The row's checkbox takes the focus after "Select": this button is inert then.
  const selecting = useRef(false)
  const [collisionPadding, setCollisionPadding] = useState({
    top: 8,
    right: 8,
    bottom: 8,
    left: 8,
  })
  const syncPadding = () => {
    const pad = formBarPadding()
    setCollisionPadding((prev) => (prev.bottom === pad.bottom ? prev : pad))
  }
  // Null: under its button. Kept while the menu animates closed.
  const [point, setPoint] = useState<MenuPoint | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (!open) return
    syncPadding()
    setPoint((trigger.current && pointers.get(trigger.current)) ?? null)
  }, [open])
  // A right-click on a row that is running asks for nothing later either.
  const refused = Boolean(open && running)
  useEffect(() => {
    if (refused) onOpenChange?.(false)
    // Only when it is refused: `onOpenChange` is a new function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused])
  const changeOpen = (next: boolean) => {
    // Its own button, or closing: the next opening is under the button again.
    if (trigger.current) pointers.delete(trigger.current)
    onOpenChange?.(next)
  }
  const anchor = useMenuPoint({
    point,
    open: Boolean(open && point),
    popup,
    onClose: () => changeOpen(false),
  })
  if (items.length === 0) return null
  const safe = items.filter((item) => !item.destructive)
  const destructive = items.filter((item) => item.destructive)
  const render = (item: RowMenuItem, index: number) => {
    const Icon = item.icon
    const content = (
      <>
        {Icon ? <Icon aria-hidden /> : null}
        {item.hint ? (
          <span className="grid min-w-0">
            <span>{item.label}</span>
            <span className="text-xs text-muted-foreground group-focus/dropdown-menu-item:text-foreground group-data-[variant=destructive]/dropdown-menu-item:text-danger-fg group-focus/dropdown-menu-item:group-data-[variant=destructive]/dropdown-menu-item:text-danger-fg">
              {item.hint}
            </span>
          </span>
        ) : (
          item.label
        )}
        {item.shortcut ? (
          <DropdownMenuShortcut>{item.shortcut}</DropdownMenuShortcut>
        ) : null}
      </>
    )
    const href = safeHref(item.href)
    return (
      <Fragment key={`${item.label}-${index}`}>
        {item.separatorBefore && index > 0 ? <DropdownMenuSeparator /> : null}
        {href && !item.disabled ? (
          <DropdownMenuItem
            variant={item.destructive ? "destructive" : "default"}
            render={<Link href={href} />}
          >
            {content}
          </DropdownMenuItem>
        ) : item.href !== undefined ? (
          // Disabled or off-site/malformed href from data: shown, not a link.
          <DropdownMenuItem
            disabled
            variant={item.destructive ? "destructive" : "default"}
          >
            {content}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={item.disabled}
            variant={item.destructive ? "destructive" : "default"}
            onClick={() => run(item)}
          >
            {content}
          </DropdownMenuItem>
        )}
      </Fragment>
    )
  }
  if (items.length === 1 && !heading && !selectRow && open === undefined) {
    const only = items[0]
    const Icon = only.icon
    const href = safeHref(only.href)
    const labelled = size === "icon"
    const hasLabel = labelled || !Icon
    const buttonSize = !hasLabel
      ? size
      : size === "icon-xs"
        ? ("xs" as const)
        : size === "icon-sm"
          ? ("sm" as const)
          : ("default" as const)
    const shared = {
      variant: only.destructive
        ? variant === "outline"
          ? ("outline-danger" as const)
          : ("ghost-danger" as const)
        : variant,
      size: buttonSize,
      "aria-label": hasLabel ? undefined : only.label,
      "data-slot": "row-action",
      className: cn(
        !only.destructive && variant === "ghost" && "text-muted-foreground",
        "in-data-[slot=table-cell]:-my-0.5 in-data-[slot=table-cell]:-mr-1.5",
        className
      ),
    }
    const content = (
      <>
        {running ? (
          <Spinner
            aria-hidden="true"
            role={undefined}
            aria-label={undefined}
            data-icon={labelled ? "inline-start" : undefined}
          />
        ) : Icon ? (
          <Icon aria-hidden data-icon={labelled ? "inline-start" : undefined} />
        ) : null}
        {hasLabel ? only.label : null}
      </>
    )
    const button =
      href && !only.disabled ? (
        <Button {...shared} nativeButton={false} render={<Link href={href} />}>
          {content}
        </Button>
      ) : (
        <Button
          {...shared}
          // Disabled, or an off-site href from data: shown as a disabled button, not a link.
          // focusableWhenDisabled keeps the disabled-reason hint tooltip reachable by keyboard.
          disabled={only.disabled || only.href !== undefined || running}
          focusableWhenDisabled
          aria-busy={running || undefined}
          onClick={() => run(only)}
        >
          {content}
        </Button>
      )
    if (labelled || !Icon) return button
    return (
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipContent>{only.hint ?? only.label}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu
      open={open === undefined ? undefined : open && !running}
      onOpenChange={(next, details) => {
        if (next && running) {
          details.cancel()
          return
        }
        if (next) syncPadding()
        changeOpen(next)
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            variant={variant}
            size={size}
            aria-label={label}
            aria-busy={running || undefined}
            data-slot="row-menu"
            // Touch: Button's 40px hit area, so a near miss opens the
            // menu, not the row link under it.
            className={cn(
              variant === "ghost" && "text-muted-foreground",
              "in-data-[slot=table-cell]:-mr-1.5",
              className
            )}
          />
        }
      >
        {running ? (
          <Spinner aria-hidden="true" role={undefined} aria-label={undefined} />
        ) : (
          <MoreIcon />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={point ? "start" : align}
        anchor={point ? anchor : undefined}
        sideOffset={point ? 0 : undefined}
        collisionPadding={collisionPadding}
        className="max-w-60 min-w-44"
        ref={popup}
        finalFocus={() => {
          if (!selecting.current) {
            // Asked once the menu has faded out: a dialog the item opened has
            // the focus by then, and keeps it.
            const active = document.activeElement
            return (
              !active ||
              active === document.body ||
              active === trigger.current ||
              !!popup.current?.contains(active)
            )
          }
          selecting.current = false
          return (
            trigger.current
              ?.closest("tr, li")
              ?.querySelector<HTMLElement>("[data-row-select]") ?? true
          )
        }}
      >
        {heading ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>{heading}</DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {safe.map(render)}
        {selectRow ? (
          <DropdownMenuItem
            onClick={() => {
              selecting.current = true
              selectRow()
            }}
          >
            <ListChecksIcon aria-hidden />
            Select
          </DropdownMenuItem>
        ) : null}
        {destructive.length && (safe.length || selectRow) ? (
          <DropdownMenuSeparator />
        ) : null}
        {destructive.map(render)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const rowMenuButton = (row: Element) =>
  row.querySelector<HTMLElement>('[data-slot="row-menu"]')

/**
 * Keyboard and pointer openers for a row's menu: right-click opens it at the
 * pointer, Shift+F10 (or the ContextMenu key) under its button. Spread on the
 * row; pass `open`/`setOpen` to RowMenu.
 *
 *   const [menuOpen, setMenuOpen] = useState(false)
 *   <tr {...rowMenuOpeners(setMenuOpen)}> ... <RowMenu open={menuOpen} onOpenChange={setMenuOpen} ... />
 */
export function rowMenuOpeners(setOpen: (open: boolean) => void) {
  return {
    onContextMenu: (event: React.MouseEvent) => {
      if ((event.target as HTMLElement).closest("input,textarea")) return
      event.preventDefault()
      const button = rowMenuButton(event.currentTarget)
      // Already open: the event the Menu key sends after its keydown, or a
      // right-click in the menu itself, which React passes on to the row.
      if (button?.getAttribute("aria-expanded") === "true") return
      if (button) pointers.set(button, { x: event.clientX, y: event.clientY })
      // A right-click focuses nothing useful; the menu hands focus back to
      // whatever had it, so let that be its own button.
      button?.focus({ preventScroll: true })
      setOpen(true)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (
        (event.key === "F10" && event.shiftKey) ||
        event.key === "ContextMenu"
      ) {
        event.preventDefault()
        const button = rowMenuButton(event.currentTarget)
        if (button) pointers.delete(button)
        setOpen(true)
      }
    },
  }
}
