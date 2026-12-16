"use client"

import { useMemo, useState } from "react"
import { ChevronRightIcon } from "lucide-react"

import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import { RowLink } from "@/components/kit/row-link"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
import { safeHref } from "@/lib/safe-href"
import { cn } from "@/lib/utils"

export type TreeNode = {
  key: string
  /** The node this one sits under; `null` for a root. */
  parent: string | null
  title: string
  /** Beside the title: a Tag or badge. */
  badge?: React.ReactNode
  /** Under the title. */
  detail?: React.ReactNode
  /** At the row's end: counts, a time. A `Time` gets a fixed width, so what
   *  stands before it ends on one edge from row to row. */
  meta?: React.ReactNode
  /** Same-origin path; the whole row opens it. */
  href?: string
}

const titleMatches = (node: TreeNode, query: string) =>
  node.title.toLowerCase().includes(query.trim().toLowerCase())

/** Whether the search finds anything, for a screen that frames the tree. */
export const treeHasMatch = (nodes: readonly TreeNode[], query: string) =>
  nodes.some((node) => titleMatches(node, query))

function rowFocusTarget(row: Element | null | undefined): HTMLElement | null {
  if (!row) return null
  return (
    row.querySelector<HTMLElement>('[data-row-link]:not([aria-hidden="true"])') ??
    row.querySelector<HTMLElement>("button:not(:disabled)")
  )
}

/**
 * Things that inherit from one another, shown as the hierarchy they are:
 * policies, folders, org units. A list surface drawn like a table: rows from
 * edge to edge, a hairline between them, each level one step further in. It
 * frames itself, so never put it in a Card. Branches fold with the arrow (open
 * by default); with `href` the whole row opens that node. `query` keeps the
 * nodes whose title matches, and the path down to them. In a narrow column
 * (a phone) the `meta` goes under the text and the levels are closer together.
 */
export function TreeList({
  label,
  nodes,
  query = "",
  empty,
  className,
}: {
  /** Names the tree for assistive tech. */
  label: string
  nodes: readonly TreeNode[]
  query?: string
  /** Shown when nothing matches. */
  empty?: React.ReactNode
  className?: string
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const { children, roots, shown } = useMemo(() => {
    const children = new Map<string | null, TreeNode[]>()
    const byKey = new Map(nodes.map((node) => [node.key, node]))
    for (const node of nodes) {
      // A parent that is not in the list makes the node a root.
      const parent = node.parent && byKey.has(node.parent) ? node.parent : null
      children.set(parent, [...(children.get(parent) ?? []), node])
    }
    let shown: Set<string> | null = null
    if (query.trim()) {
      shown = new Set()
      for (const node of nodes) {
        if (!titleMatches(node, query)) continue
        for (
          let at: TreeNode | undefined = node;
          at;
          at = at.parent ? byKey.get(at.parent) : undefined
        )
          shown.add(at.key)
      }
    }
    return { children, roots: children.get(null) ?? [], shown }
  }, [nodes, query])

  const visible = (list: readonly TreeNode[]) =>
    shown ? list.filter((node) => shown.has(node.key)) : list
  if (visible(roots).length === 0) return empty ? <>{empty}</> : null
  // While searching every branch on the path is open.
  const searching = shown !== null
  const isOpen = (key: string) => searching || !closed.has(key)

  // The frame's corners: the first row and the last one shown.
  const firstKey = visible(roots)[0].key
  let lastKey = visible(roots).at(-1)!.key
  for (;;) {
    const under = isOpen(lastKey) ? visible(children.get(lastKey) ?? []) : []
    if (under.length === 0) break
    lastKey = under.at(-1)!.key
  }

  const branch = (list: readonly TreeNode[], depth: number) => (
    <ul>
      {visible(list).map((node) => {
        const kids = visible(children.get(node.key) ?? [])
        const open = isOpen(node.key)
        const href = safeHref(node.href)
        return (
          <li key={node.key}>
            <div
              data-slot="tree-row"
              {...cutTextTitles}
              style={{ "--depth": depth } as React.CSSProperties}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.altKey ||
                  (event.target as HTMLElement | null)?.closest(
                    "input,textarea"
                  )
                ) {
                  return
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  const tree = event.currentTarget.closest(
                    '[data-slot="tree-list"]'
                  )
                  if (!tree) return
                  const rows = Array.from(
                    tree.querySelectorAll<HTMLElement>('[data-slot="tree-row"]')
                  ).filter(
                    (row) =>
                      !row.closest("[hidden]") && rowFocusTarget(row) !== null
                  )
                  const index = rows.indexOf(event.currentTarget)
                  if (index === -1) return
                  const target = rowFocusTarget(
                    rows[index + (event.key === "ArrowDown" ? 1 : -1)]
                  )
                  if (target) {
                    event.preventDefault()
                    target.focus()
                  }
                  return
                }
                if (event.key === "ArrowRight") {
                  if (kids.length === 0) return
                  if (!open && !searching) {
                    event.preventDefault()
                    setClosed((current) => {
                      const next = new Set(current)
                      next.delete(node.key)
                      return next
                    })
                  } else if (open) {
                    const firstChildTarget = rowFocusTarget(
                      event.currentTarget
                        .closest("li")
                        ?.querySelector(
                          ':scope > [data-slot="collapsible"] > [data-slot="collapsible-content"] > div > ul > li > [data-slot="tree-row"]'
                        )
                    )
                    if (firstChildTarget) {
                      event.preventDefault()
                      firstChildTarget.focus()
                    }
                  }
                } else if (event.key === "ArrowLeft") {
                  if (kids.length > 0 && open && !searching) {
                    event.preventDefault()
                    setClosed((current) => {
                      const next = new Set(current)
                      next.add(node.key)
                      return next
                    })
                  } else if (node.parent) {
                    const parentTarget = rowFocusTarget(
                      event.currentTarget
                        .closest("ul")
                        ?.parentElement?.closest("li")
                        ?.querySelector(':scope > [data-slot="tree-row"]')
                    )
                    if (parentTarget) {
                      event.preventDefault()
                      parentTarget.focus()
                    }
                  }
                }
              }}
              className={cn(
                // The arrow's icon starts on the 16px line of a table's first
                // cell; a level is 16px, 24px where there is room. The
                // hairline is inside the 44px, as in a table.
                "grid min-h-11 grid-cols-[1.5rem_minmax(0,1fr)] content-center items-center gap-x-1 border-t py-2 pr-4 pl-[calc(0.75rem+var(--depth)*1rem)] @lg/tree:grid-cols-[1.5rem_minmax(0,1fr)_auto] @lg/tree:pl-[calc(0.75rem+var(--depth)*1.5rem)]",
                // No hairline over the first row; the end rows' focus ring
                // follows the frame's corners.
                node.key === firstKey && "rounded-t-xl border-t-0",
                node.key === lastKey && "rounded-b-xl",
                href && "row-host"
              )}
            >
              {href ? (
                <RowLink href={href} label={`Open ${node.title}`} />
              ) : null}
              {kids.length > 0 ? (
                <button
                  type="button"
                  disabled={searching}
                  aria-expanded={open}
                  aria-label={`${open ? "Fold" : "Unfold"} ${node.title}`}
                  onClick={() => {
                    if (searching) return
                    setClosed((current) => {
                      const next = new Set(current)
                      if (next.has(node.key)) next.delete(node.key)
                      else next.add(node.key)
                      return next
                    })
                  }}
                  // Above the row's link, so it folds instead of opening.
                  className={cn(
                    "touch-hit relative z-[1] row-span-2 grid size-6 place-items-center rounded-sm text-muted-foreground transition-[color,background-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    searching
                      ? "cursor-not-allowed opacity-40"
                      : href
                        ? "cursor-pointer hover:bg-press hover:text-foreground"
                        : "cursor-pointer hover:bg-hover hover:text-foreground"
                  )}
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-4 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                      open && "rotate-90"
                    )}
                  />
                </button>
              ) : null}
              <div className="col-start-2 min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <CutText className="min-w-0 text-sm font-medium">
                    {node.title}
                  </CutText>
                  {node.badge}
                </div>
                {node.detail ? (
                  <div className="truncate text-xs text-muted-foreground">
                    {node.detail}
                  </div>
                ) : null}
              </div>
              {node.meta ? (
                <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums @lg/tree:col-start-3 @lg/tree:gap-x-4 @lg/tree:pl-3 @lg/tree:[&_time]:min-w-16 @lg/tree:[&_time]:text-right">
                  {node.meta}
                </div>
              ) : null}
            </div>
            {kids.length > 0 ? (
              <Collapsible open={open}>
                <CollapsibleContent>{branch(kids, depth + 1)}</CollapsibleContent>
              </Collapsible>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
  return (
    <nav
      aria-label={label}
      data-slot="tree-list"
      className={cn("@container/tree overflow-clip surface", className)}
    >
      {branch(roots, 0)}
    </nav>
  )
}
