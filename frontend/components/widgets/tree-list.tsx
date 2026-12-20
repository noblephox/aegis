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

/** Depth-driven left inset shared by `TreeList` rows and tree route skeletons. */
export const TREE_ROW_INDENT =
  "pl-[calc(0.75rem+min(var(--depth),6)*1rem)] @lg/tree:pl-[calc(0.75rem+min(var(--depth),6)*1.5rem)]"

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
  defaultExpandDepth,
  defaultCollapsed = false,
  empty,
  className,
}: {
  /** Names the tree for assistive tech. */
  label: string
  nodes: readonly TreeNode[]
  query?: string
  /** Branches at `depth >= defaultExpandDepth` start collapsed. Omit to open all branches. */
  defaultExpandDepth?: number
  /** Shorthand for `defaultExpandDepth={0}`: start with all branches collapsed. */
  defaultCollapsed?: boolean
  /** Shown when nothing matches. */
  empty?: React.ReactNode
  className?: string
}) {
  const effectiveExpandDepth =
    defaultExpandDepth !== undefined && Number.isFinite(defaultExpandDepth)
      ? Math.max(0, Math.floor(defaultExpandDepth))
      : defaultCollapsed
        ? 0
        : Number.POSITIVE_INFINITY
  const [openOverrides, setOpenOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map())
  const { children, roots, shown } = useMemo(() => {
    const children = new Map<string | null, TreeNode[]>()
    const byKey = new Map(nodes.map((node) => [node.key, node]))
    for (const node of nodes) {
      // A parent that is not in the list (or points to itself) makes the node a root.
      const parent =
        node.parent && node.parent !== node.key && byKey.has(node.parent)
          ? node.parent
          : null
      let list = children.get(parent)
      if (!list) {
        list = []
        children.set(parent, list)
      }
      list.push(node)
    }
    let shown: Set<string> | null = null
    if (query.trim()) {
      shown = new Set()
      for (const node of nodes) {
        if (!titleMatches(node, query)) continue
        const visited = new Set<string>()
        for (
          let at: TreeNode | undefined = node;
          at && !visited.has(at.key);
          at = at.parent ? byKey.get(at.parent) : undefined
        ) {
          visited.add(at.key)
          shown.add(at.key)
        }
      }
    }
    return { children, roots: children.get(null) ?? [], shown }
  }, [nodes, query])

  const visible = (list: readonly TreeNode[]) =>
    shown ? list.filter((node) => shown.has(node.key)) : list
  const visibleRoots = visible(roots)
  if (visibleRoots.length === 0) return empty ? <>{empty}</> : null
  // While searching every branch on the path is open.
  const searching = shown !== null
  const isOpen = (key: string, depth: number) =>
    searching || (openOverrides.get(key) ?? depth < effectiveExpandDepth)

  // The frame's corners: the first row and the last one shown (cycle-guarded).
  const firstKey = visibleRoots[0].key
  let lastKey = visibleRoots.at(-1)!.key
  let lastDepth = 0
  const visitedLast = new Set<string>([lastKey])
  for (;;) {
    const under = isOpen(lastKey, lastDepth)
      ? visible(children.get(lastKey) ?? []).filter(
          (node) => !visitedLast.has(node.key)
        )
      : []
    if (under.length === 0) break
    lastKey = under.at(-1)!.key
    lastDepth += 1
    visitedLast.add(lastKey)
  }

  const branch = (
    list: readonly TreeNode[],
    depth: number,
    path: ReadonlySet<string>
  ) => (
    <ul>
      {visible(list)
        .filter((node) => !path.has(node.key))
        .map((node) => {
          const nextPath = new Set(path)
          nextPath.add(node.key)
          const kids = visible(children.get(node.key) ?? []).filter(
            (child) => !nextPath.has(child.key)
          )
          const open = isOpen(node.key, depth)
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
                      setOpenOverrides((current) => {
                        const next = new Map(current)
                        next.set(node.key, true)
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
                      setOpenOverrides((current) => {
                        const next = new Map(current)
                        next.set(node.key, false)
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
                  // cell; a level is 16px, 24px where there is room (clamped at 6
                  // levels so deeply nested trees stay legible). The hairline is
                  // inside the 44px, as in a table.
                  "grid min-h-11 grid-cols-[1.5rem_minmax(0,1fr)] content-center items-center gap-x-1 gap-y-1 border-t py-2 pr-4 @lg/tree:grid-cols-[1.5rem_minmax(0,1fr)_auto] @lg/tree:gap-y-0",
                  TREE_ROW_INDENT,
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
                      const nextOpen = !open
                      setOpenOverrides((current) => {
                        const next = new Map(current)
                        next.set(node.key, nextOpen)
                        return next
                      })
                    }}
                    // Above the row's link, so it folds instead of opening.
                    className={cn(
                      "touch-hit relative z-[1] grid size-6 place-items-center rounded-sm text-muted-foreground transition-[color,background-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      Boolean(node.meta) && "row-span-2 @lg/tree:row-span-1",
                      searching
                        ? "cursor-not-allowed opacity-(--disabled-opacity)"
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
                <div className="col-start-2 grid min-w-0 gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <CutText className="text-sm font-medium">
                      {node.title}
                    </CutText>
                    {node.badge}
                  </div>
                  {node.detail ? (
                    typeof node.detail === "string" ||
                    typeof node.detail === "number" ? (
                      <CutText
                        as="div"
                        text={String(node.detail)}
                        className="text-xs text-muted-foreground"
                      >
                        {node.detail}
                      </CutText>
                    ) : (
                      <CutText
                        as="div"
                        className="text-xs text-muted-foreground"
                        onPointerEnter={(event) => {
                          const el = event.currentTarget
                          const full = el.textContent?.trim()
                          if (full && el.scrollWidth > el.clientWidth + 1)
                            el.title = full
                          else el.removeAttribute("title")
                        }}
                      >
                        {node.detail}
                      </CutText>
                    )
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
                  <CollapsibleContent>
                    {branch(kids, depth + 1, nextPath)}
                  </CollapsibleContent>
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
      {branch(roots, 0, new Set())}
    </nav>
  )
}
