import { ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"

import { CutText } from "@/components/kit/cut-text"
import { TableHead } from "@/components/ui/table"
import { cn } from "@/lib/utils"

/**
 * A table's column head, with the sort button when the column sorts
 * (`onSort`): the header text and an arrow for the direction, `aria-sort` on
 * the cell. One for ListTable and DataTable, so their heads
 * look and read the same.
 *
 * The word is level with the cells under it, the arrow sits in the cell's own
 * side padding, and the button has the same 6px before the word and behind the
 * arrow. In a column as narrow as its head the last 6px lie in the next cell's
 * padding, up to where that one's button begins, so the arrow costs the column
 * next to nothing (`columnHeadPx` in table-columns.ts counts on it).
 * In a table too narrow for all it holds, the arrows of the columns that are
 * not the sort give way first: they show when the head is pointed at or
 * focused (`--idle-arrow`, set by the column widths). Nothing moves either way.
 * The order the list opens with (`isDefault`) has its arrow too, as quiet as
 * those: it tells the order, not that someone set it.
 */
export function SortHead({
  sorted,
  isDefault = false,
  align,
  colId,
  colSpan,
  style,
  className,
  onSort,
  children,
}: {
  /** The column's current direction; falsy when it isn't the sort. */
  sorted?: "asc" | "desc" | false | null
  /** `sorted` is the order the list opens with. */
  isDefault?: boolean
  align?: "start" | "end"
  /** Optional column identifier emitted as `data-col-id` on the `<th>`. */
  colId?: string
  colSpan?: number
  style?: React.CSSProperties
  className?: string
  /** Makes the head a sort button; omit for a plain head. */
  onSort?: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}) {
  return (
    <TableHead
      data-col-id={colId}
      colSpan={colSpan}
      style={style}
      aria-sort={
        sorted === "asc"
          ? "ascending"
          : sorted === "desc"
            ? "descending"
            : undefined
      }
      className={cn(
        // Touch: the head row is 40px, the sort button's hit area.
        "pointer-coarse:h-10",
        // A sort button cuts its own word, and its room may pass the cell's edge.
        !onSort && "overflow-hidden text-ellipsis",
        align === "end" && "text-right",
        className
      )}
    >
      {onSort ? (
        <div
          className={cn(
            "flex min-w-0 items-center",
            align === "end" && "justify-end"
          )}
        >
          <button
            type="button"
            onClick={onSort}
            className={cn(
              "group/sort touch-hit relative flex h-6 max-w-[calc(100%+1.5rem)] min-w-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 transition-[color,background-color,box-shadow] duration-150 ease-out outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              align === "end"
                ? "-mr-1.5 -ml-4.5 flex-row-reverse"
                : "-mr-4.5 -ml-1.5",
              sorted && !isDefault && "text-foreground"
            )}
          >
            {typeof children === "string" && children.length > 0 ? (
              <CutText>{children}</CutText>
            ) : (
              <span className="min-w-0 truncate">{children}</span>
            )}
            <span
              aria-hidden
              className="inline-grid size-3 shrink-0 place-items-center"
            >
              <ArrowUpIcon
                className={cn(
                  "col-start-1 row-start-1 size-3 transition-[scale,rotate,opacity] duration-150 ease-out",
                  sorted
                    ? cn(
                        "scale-100",
                        isDefault
                          ? "opacity-60 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100"
                          : "opacity-100",
                        sorted === "desc" && "rotate-180"
                      )
                    : "scale-75 opacity-0"
                )}
              />
              <ArrowUpDownIcon
                className={cn(
                  "col-start-1 row-start-1 size-3 transition-[scale,opacity] duration-150 ease-out",
                  sorted
                    ? "scale-75 opacity-0"
                    : "scale-100 opacity-(--idle-arrow,0.5) group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100"
                )}
              />
            </span>
          </button>
        </div>
      ) : typeof children === "string" && children.length > 0 ? (
        <CutText>{children}</CutText>
      ) : (
        children
      )}
    </TableHead>
  )
}
