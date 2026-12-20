"use client"

import { Fragment, useContext, useRef, useState } from "react"
import Link from "next/link"
import { ListChecksIcon, MoreHorizontalIcon, type LucideIcon } from "lucide-react"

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
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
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
   * The action. May return a promise: a destructive item's Undo toast then
   * waits for it and shows only when it resolves; a rejection shows an
   * error toast instead (and is not left unhandled).
   */
  onSelect?: () => unknown
  /**
   * Destructive items (Delete, Reset item) are moved after a separator at
   * the end, styled red, and must say how to undo: after onSelect an Undo
   * toast shows `title` and calls this item's own `onUndo`. Make it restore
   * exactly what this item removed (e.g. re-insert that line at its position),
   * not a generic "undo last edit": the toast outlives later edits, and a blind undo would
   * revert whatever was done last instead.
   *
   * `"dialog"`: destructive, but a ConfirmDialog follows; placed and styled
   * the same, no toast here: the dialog's confirm raises the Undo toast.
   * Labels never end in "..." (docs/DESIGN_GUIDELINES.md §8).
   */
  destructive?: { title: string; onUndo: () => void } | "dialog"
  /** Start a new group above this item. */
  separatorBefore?: boolean
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  !!value &&
  (typeof value === "object" || typeof value === "function") &&
  typeof (value as { then?: unknown }).then === "function"

/** Runs an item: its action, then (destructive) the Undo toast or (failure) an error toast. */
function runItem(item: RowMenuItem) {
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
      title: `Couldn’t ${item.label.toLowerCase()}`,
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
  if (isThenable(result)) result.then(done, failed)
  else done()
}

/**
 * The "⋯" row menu (docs/DESIGN_GUIDELINES.md §6: not ☰, which means navigation). Items in the
 * order given, destructive ones last after a separator, each destructive
 * item followed by an Undo toast. Controlled `open` lets a row open it
 * from right-click or Shift+F10.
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
 *       destructive: { title: "Invoice 2041 archived", onUndo: () => restore(id) } },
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
  className?: string
}) {
  const selectRow = useContext(RowSelectContext)
  const trigger = useRef<HTMLButtonElement>(null)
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
  useIsomorphicLayoutEffect(() => {
    if (open) syncPadding()
  }, [open])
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
            onClick={() => runItem(item)}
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
        {Icon ? (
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
          disabled={only.disabled || only.href !== undefined}
          focusableWhenDisabled
          onClick={() => runItem(only)}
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
      open={open}
      onOpenChange={(next) => {
        if (next) syncPadding()
        onOpenChange?.(next)
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            variant={variant}
            size={size}
            aria-label={label}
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
        <MoreHorizontalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        collisionPadding={collisionPadding}
        className="min-w-44 max-w-60"
        finalFocus={() => {
          if (!selecting.current) return true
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

/**
 * Keyboard and pointer openers for a row's menu: right-click and Shift+F10
 * (or the ContextMenu key). Spread on the row; pass `open`/`setOpen` to RowMenu.
 *
 *   const [menuOpen, setMenuOpen] = useState(false)
 *   <tr {...rowMenuOpeners(setMenuOpen)}> ... <RowMenu open={menuOpen} onOpenChange={setMenuOpen} ... />
 */
export function rowMenuOpeners(setOpen: (open: boolean) => void) {
  return {
    onContextMenu: (event: React.MouseEvent) => {
      if ((event.target as HTMLElement).closest("input,textarea")) return
      event.preventDefault()
      // A right-click focuses nothing useful; the menu hands focus back to
      // whatever had it, so let that be its own button.
      event.currentTarget
        .querySelector<HTMLElement>('[data-slot="row-menu"]')
        ?.focus({ preventScroll: true })
      setOpen(true)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (
        (event.key === "F10" && event.shiftKey) ||
        event.key === "ContextMenu"
      ) {
        event.preventDefault()
        setOpen(true)
      }
    },
  }
}
