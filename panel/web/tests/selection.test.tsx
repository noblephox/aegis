import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const navigate = vi.fn()
vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    onClick,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean | null
  }) => {
    void _prefetch
    return (
      <a
        // eslint-disable-next-line no-restricted-syntax -- the stand-in for next/link itself
        href={href}
        {...rest}
        onClick={(event) => {
          onClick?.(event)
          event.preventDefault()
          navigate(href)
        }}
      />
    )
  },
}))

import { DataTable, type Columns } from "@/components/kit/data-table"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import { useRowSelection, type RowSelection } from "@/hooks/use-row-selection"
import {
  BULK_TYPE_THRESHOLD,
  bulkConfirmPhrase,
  isOnlyPage,
  namesSummary,
  offPageCount,
  offPageNote,
  pageState,
  prune,
  selectPage,
  toggleOne,
  toggleRange,
} from "@/lib/selection"

const ORDER = ["a", "b", "c", "d", "e"]
const set = (...ids: string[]) => new Set(ids)

describe("selection logic", () => {
  it("writes counts with the thousands separator", () => {
    expect(offPageCount(4980)).toBe("4,980 on other pages")
    const off = Array.from({ length: 1205 }, (_, i) => `x${i}`)
    expect(offPageNote(off, 2)).toBe(
      "1,205 of them are on other pages: x0, x1 and 1,203 more."
    )
    expect(namesSummary(off, 1)).toBe("x0 +1,204")
  })

  it("toggles one id", () => {
    expect([...toggleOne(set(), "a", true)]).toEqual(["a"])
    expect([...toggleOne(set("a"), "a", false)]).toEqual([])
  })

  it("selects an inclusive range from the anchor, either direction", () => {
    expect([...toggleRange(set(), ORDER, "b", "d", true)].sort()).toEqual([
      "b",
      "c",
      "d",
    ])
    expect([...toggleRange(set(), ORDER, "d", "b", true)].sort()).toEqual([
      "b",
      "c",
      "d",
    ])
  })

  it("a range takes the clicked row's new state (deselect a range)", () => {
    const all = set(...ORDER)
    expect([...toggleRange(all, ORDER, "a", "c", false)].sort()).toEqual([
      "d",
      "e",
    ])
  })

  it("without an anchor on screen a range is a single toggle", () => {
    expect([...toggleRange(set(), ORDER, null, "c", true)]).toEqual(["c"])
    expect([...toggleRange(set(), ORDER, "zz", "c", true)]).toEqual(["c"])
  })

  it("page state, and Select this page", () => {
    expect(pageState(set(), [])).toBe("none")
    expect(pageState(set("a"), ["a", "b"])).toBe("some")
    expect(pageState(set("a", "b", "x"), ["a", "b"])).toBe("all")
    // some of the page → add the page, keeping other pages' ids
    expect([...selectPage(set("a", "x"), ["a", "b"])].sort()).toEqual([
      "a",
      "b",
      "x",
    ])
    // the page is all in → narrow to the page (back from Select all)
    expect([...selectPage(set("a", "b", "x"), ["a", "b"])]).toEqual(["a", "b"])
    expect(isOnlyPage(set("a", "b", "x"), ["a", "b"])).toBe(false)
    expect(isOnlyPage(set("a", "b"), ["a", "b"])).toBe(true)
    expect(isOnlyPage(set(), [])).toBe(false)
  })

  it("prunes to the rows that still exist, in row order", () => {
    expect(prune(set("c", "gone", "a"), ORDER)).toEqual(["a", "c"])
  })

  it("asks to type a phrase only past the threshold", () => {
    const noun = { one: "item", other: "items" }
    expect(
      bulkConfirmPhrase("Delete", BULK_TYPE_THRESHOLD, noun)
    ).toBeUndefined()
    expect(bulkConfirmPhrase("Delete", 12, noun)).toBe("delete 12 items")
    expect(bulkConfirmPhrase("Delete", 1, noun, 0)).toBe("delete 1 item")
  })
})

describe("useRowSelection", () => {
  it("anchors ranges on the last row clicked", () => {
    const { result } = renderHook(() => useRowSelection())
    act(() => result.current.toggle("b", true))
    act(() => result.current.toggle("d", true, { range: true, order: ORDER }))
    expect([...result.current.ids].sort()).toEqual(["b", "c", "d"])
    // The anchor moved to d: Shift on a now runs a..d.
    act(() => result.current.toggle("a", false, { range: true, order: ORDER }))
    expect(result.current.ids).toEqual([])
  })

  it("clears when the reset key (the filter) changes", () => {
    const { result, rerender } = renderHook(
      ({ q }) => useRowSelection({ resetKey: q }),
      { initialProps: { q: "" } }
    )
    act(() => result.current.toggle("a", true))
    rerender({ q: "" })
    expect(result.current.count).toBe(1)
    rerender({ q: "oz" })
    expect(result.current.count).toBe(0)
  })

  it("drops ids that left the data, and keeps them across a re-ordered poll", () => {
    const { result, rerender } = renderHook(
      ({ rowIds }) => useRowSelection({ rowIds }),
      { initialProps: { rowIds: ["a", "b", "c"] } }
    )
    act(() => result.current.set(["a", "c"]))
    rerender({ rowIds: ["c", "b", "a"] })
    expect(result.current.ids).toEqual(["c", "a"])
    rerender({ rowIds: ["b", "a"] })
    expect(result.current.ids).toEqual(["a"])
    expect(result.current.isSelected("c")).toBe(false)
  })

  it("sets clearedByReset even when rowIds is already filtered in the same render as resetKey", () => {
    const { result, rerender } = renderHook(
      ({ q, rowIds }) => useRowSelection({ resetKey: q, rowIds }),
      { initialProps: { q: "", rowIds: ["a", "b", "c"] } }
    )
    act(() => result.current.toggle("a", true))
    expect(result.current.count).toBe(1)

    // Filter changes AND filters out "a" in the exact same render.
    rerender({ q: "only-b", rowIds: ["b"] })
    expect(result.current.count).toBe(0)
    expect(result.current.clearedByReset).toBe(true)
  })

  it("prunes disappeared rowIds before a later filter change so clearedByReset stays false (C2-13)", () => {
    const { result, rerender } = renderHook(
      ({ q, rowIds }) => useRowSelection({ resetKey: q, rowIds }),
      { initialProps: { q: "enabled", rowIds: ["a", "b"] } }
    )
    act(() => result.current.toggle("a", true))
    expect(result.current.count).toBe(1)

    // Row "a" leaves the list without a filter change (e.g. bulk mute/delete).
    rerender({ q: "enabled", rowIds: ["b"] })
    expect(result.current.count).toBe(0)
    expect(result.current.clearedByReset).toBe(false)

    // A later filter change happens while 0 rows are selected.
    rerender({ q: "", rowIds: ["a", "b"] })
    expect(result.current.count).toBe(0)
    expect(result.current.clearedByReset).toBe(false)
  })
})

type Row = { name: string; items: number }
const ROWS: Row[] = ["alpha", "beta", "gamma", "delta"].map((name, i) => ({
  name,
  items: 10 - i,
}))
const COLUMNS: Columns<Row> = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "items", header: "Items" },
]

function Harness({
  data,
  onSelection,
}: {
  data: Row[]
  onSelection?: (s: RowSelection) => void
}) {
  const selection = useRowSelection({ rowIds: data.map((r) => r.name) })
  onSelection?.(selection)
  return (
    <DataTable
      columns={COLUMNS}
      data={data}
      getRowId={(r) => r.name}
      rowHref={(r) => `/r/${r.name}`}
      rowLabel={(r) => `Open ${r.name}`}
      selection={selection}
        selectionMode="always"
      selectLabel={(r) => `Select ${r.name}`}
      bulkActions={(ids) => <button type="button">Act on {ids.length}</button>}
      empty="none"
    />
  )
}

/** The bulk bar's selection chip, and one of its menu's items. */
const chip = () =>
  document.querySelector<HTMLElement>('[data-slot="bulk-select"]')!
const menuItem = (name: string | RegExp) => {
  // Open the menu unless it is open already (it may still be closing).
  if (!screen.queryByRole("menuitem", { name })) fireEvent.click(chip())
  if (!screen.queryByRole("menuitem", { name })) fireEvent.click(chip())
  return screen.getByRole("menuitem", { name })
}
const pick = (name: string | RegExp) => fireEvent.click(menuItem(name))

const box = (name: string) =>
  screen.getByRole("checkbox", { name: `Select ${name}` })
const checked = (name: string) => box(name).getAttribute("aria-checked")

describe("DataTable selection", () => {
  it("checks a row without opening it; the bulk bar counts", () => {
    navigate.mockClear()
    render(<Harness data={ROWS} />)
    fireEvent.click(box("beta"))
    expect(checked("beta")).toBe("true")
    expect(navigate).not.toHaveBeenCalled()
    const bar = screen.getByRole("region", { name: "Bulk actions" })
    expect(within(bar).getByText("1 row selected")).toBeInTheDocument()
    expect(
      within(bar).getByRole("button", { name: "Act on 1" })
    ).toBeInTheDocument()
    // The row link is in the name cell, not the checkbox cell.
    expect(
      box("beta").closest("td")?.querySelector("[data-row-link]")
    ).toBeNull()
  })

  it("Shift-click selects the range on screen", () => {
    render(<Harness data={ROWS} />)
    fireEvent.click(box("alpha"))
    fireEvent.pointerDown(box("gamma"), { shiftKey: true })
    fireEvent.click(box("gamma"), { shiftKey: true })
    expect(["alpha", "beta", "gamma", "delta"].map(checked)).toEqual([
      "true",
      "true",
      "true",
      "false",
    ])
  })

  it("Shift+mousedown on a box doesn't start a text selection, and focuses the box", () => {
    render(<Harness data={ROWS} />)
    const shifted = fireEvent.mouseDown(box("gamma"), { shiftKey: true })
    // fireEvent returns false when the default was prevented.
    expect(shifted).toBe(false)
    expect(document.activeElement).toBe(box("gamma"))
    // A plain mousedown keeps the browser's default.
    expect(fireEvent.mouseDown(box("beta"))).toBe(true)
  })

  it("the head has no checkbox; the chip selects the page, all, and clears", () => {
    render(<Harness data={ROWS} />)
    expect(
      screen.queryByRole("checkbox", { name: /Select all/ })
    ).toBeNull()
    expect(document.querySelectorAll("thead [role=checkbox]")).toHaveLength(0)
    fireEvent.click(box("alpha"))
    expect(chip()).toHaveTextContent("1 row selected")
    pick("Select all 4")
    expect(chip()).toHaveTextContent("All 4 rows selected")
    expect(["alpha", "beta", "gamma", "delta"].map(checked)).toEqual([
      "true",
      "true",
      "true",
      "true",
    ])
    // Everything is selected, and it is one page: both have nothing to do.
    expect(menuItem("Select all 4")).toHaveAttribute("aria-disabled", "true")
    expect(menuItem(/^Select this page/)).toHaveAttribute(
      "aria-disabled",
      "true"
    )
    pick("Clear selection")
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull()
  })

  it("survives re-sorting and a poll with a new array; a removed row drops out", () => {
    let latest: RowSelection | undefined
    const { rerender } = render(
      <Harness data={ROWS} onSelection={(s) => (latest = s)} />
    )
    fireEvent.click(box("beta"))
    fireEvent.click(box("delta"))
    fireEvent.click(screen.getByRole("button", { name: /Items/ }))
    expect(checked("beta")).toBe("true")
    expect(checked("delta")).toBe("true")
    rerender(
      <Harness
        data={ROWS.map((r) => ({ ...r })).reverse()}
        onSelection={(s) => (latest = s)}
      />
    )
    expect(checked("beta")).toBe("true")
    rerender(
      <Harness
        data={ROWS.filter((r) => r.name !== "delta")}
        onSelection={(s) => (latest = s)}
      />
    )
    expect(latest?.ids).toEqual(["beta"])
  })

  it("Clear empties the selection", () => {
    render(<Harness data={ROWS} />)
    fireEvent.click(box("alpha"))
    pick("Clear selection")
    expect(checked("alpha")).toBe("false")
  })
})

describe("ListTable selection & Select Mode", () => {
  const columns: ListColumn<Row>[] = [
    { id: "name", header: "Name", cell: (r) => r.name, wrap: "clamp-2" },
  ]
  function Paged({
    page,
    resetKey = "",
    selectionMode = "toggle",
    onRowOpen,
    selectAll,
  }: {
    page: Row[]
    resetKey?: string
    selectionMode?: "toggle" | "always"
    onRowOpen?: (row: Row) => void
    selectAll?: React.ComponentProps<typeof ListTable<Row>>["selectAll"]
  }) {
    const selection = useRowSelection({ resetKey })
    return (
      <ListTable
        label="Rows"
        columns={columns}
        rows={page}
        getRowId={(r) => r.name}
        rowHref={onRowOpen ? undefined : (r) => `/r/${r.name}`}
        onRowOpen={onRowOpen}
        rowLabel={(r) => `Open ${r.name}`}
        selection={selection}
        selectionMode={selectionMode}
        selectLabel={(r) => `Select ${r.name}`}
        selectAll={selectAll}
        bulkActions={() => null}
        empty="none"
      />
    )
  }

  it("Select all N fetches every id the filter matches; a failure changes nothing", async () => {
    const ids = vi.fn(async () => ROWS.map((r) => r.name))
    const { container, rerender } = render(
      <Paged page={ROWS.slice(0, 2)} selectAll={{ count: 4, ids }} />
    )
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    {
      const item = menuItem("Select all 4")
      await act(async () => {
        fireEvent.click(item)
      })
    }
    expect(ids).toHaveBeenCalledTimes(1)
    expect(chip()).toHaveTextContent("All 4 rows selected · 2 on other pages")
    expect(menuItem("Select all 4")).toHaveAttribute("aria-disabled", "true")
    // From everything straight to this page only.
    pick("Select this page (2)")
    expect(chip()).toHaveTextContent("2 rows selected")

    const failing = vi.fn(async () => {
      throw new Error("offline")
    })
    rerender(
      <Paged page={ROWS.slice(0, 2)} selectAll={{ count: 4, ids: failing }} />
    )
    {
      const item = menuItem("Select all 4")
      await act(async () => {
        fireEvent.click(item)
      })
    }
    expect(failing).toHaveBeenCalledTimes(1)
    expect(chip()).toHaveTextContent("2 rows selected")
  })

  it("defaults to Normal mode with clickable rows and no checkboxes, then enters Select Mode on row right-click", () => {
    const onOpen = vi.fn()
    const { container } = render(
      <Paged page={ROWS.slice(0, 2)} onRowOpen={onOpen} />
    )

    // Normal mode: zero checkboxes, clicking row opens it via onRowOpen.
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0)
    fireEvent.click(screen.getByRole("button", { name: "Open alpha" }))
    expect(onOpen).toHaveBeenCalledWith(ROWS[0])

    // Enter Select Mode via right-click on first row (also selects that row).
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(
      screen.getByRole("checkbox", { name: "Select alpha" })
    ).toHaveAttribute("aria-checked", "true")
    expect(
      screen.getByRole("table", { name: "Rows" })
    ).toHaveAttribute("data-select-mode", "true")

    // Clicking row in Select Mode toggles selection instead of opening, without
    // duplicating accessible row controls (RowAction is aria-hidden + tabIndex -1).
    onOpen.mockClear()
    expect(screen.queryByRole("button", { name: "Select beta" })).toBeNull()
    const betaRow = container.querySelectorAll("tbody tr")[1]!
    const rowToggleBtn = betaRow.querySelector<HTMLButtonElement>("[data-row-link]")!
    expect(rowToggleBtn).toHaveAttribute("aria-hidden", "true")
    expect(rowToggleBtn).toHaveAttribute("tabindex", "-1")
    fireEvent.click(rowToggleBtn)
    expect(checked("beta")).toBe("true")
    expect(onOpen).not.toHaveBeenCalled()

    // Clicking "Done" in the footer clears selection and returns to Normal mode.
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0)
  })

  it("marks non-select cell content inert in Select Mode so inner links and buttons cannot be focused or activated", () => {
    const innerClick = vi.fn()
    const colsWithButton: ListColumn<Row>[] = [
      {
        id: "name",
        header: "Name",
        wrap: "clamp-2",
        cell: (r) => (
          <button type="button" onClick={innerClick}>
            Inspect {r.name}
          </button>
        ),
      },
      {
        id: "items",
        header: "Items",
        cell: (r) => (
          // eslint-disable-next-line no-restricted-syntax -- fixture inner link to verify Select Mode inert wrapper
          <a href={`/items/${r.name}`}>{r.items}</a>
        ),
      },
    ]
    function InertHarness() {
      const selection = useRowSelection()
      return (
        <ListTable
          label="Inert rows"
          columns={colsWithButton}
          rows={ROWS.slice(0, 2)}
          getRowId={(r) => r.name}
          selection={selection}
          selectLabel={(r) => `Select ${r.name}`}
          bulkActions={() => null}
          empty="none"
        />
      )
    }

    const { container } = render(<InertHarness />)
    expect(
      screen.getByRole("button", { name: "Inspect alpha" }).closest("[inert]")
    ).toBeNull()

    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(
      screen.getByRole("button", { name: "Inspect alpha" }).closest("[inert]")
    ).not.toBeNull()
    expect(
      container.querySelector('a[href="/items/alpha"]')?.closest("[inert]")
    ).not.toBeNull()
    // SelectCell checkbox itself is NOT inert.
    expect(box("alpha").closest("[inert]")).toBeNull()
  })

  it("keeps Done exit button visible in footer when rows become empty during Select Mode", () => {
    const { container, rerender } = render(<Paged page={ROWS.slice(0, 2)} />)
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    rerender(<Paged page={[]} />)
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument()
  })

  it("keeps other pages' ids; Select this page adds the page, then narrows to it", () => {
    const { container, rerender } = render(<Paged page={ROWS.slice(0, 2)} />)
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(checked("alpha")).toBe("true")
    rerender(<Paged page={ROWS.slice(2)} />)
    expect(document.querySelectorAll("thead [role=checkbox]")).toHaveLength(0)
    // A server-paged table can't name every row: no "Select all".
    expect(screen.queryByRole("menuitem", { name: /^Select all/ })).toBeNull()
    pick("Select this page (2)")
    expect(chip()).toHaveTextContent("3 rows selected")
    // The page is all in: the same item now drops the other page's row.
    pick("Select this page (2)")
    expect(chip()).toHaveTextContent("2 rows selected")
    rerender(<Paged page={ROWS.slice(0, 2)} />)
    expect(checked("alpha")).toBe("false")
    expect(checked("beta")).toBe("false")
  })

  it("Escape exits Select Mode while a toast is visible, but defers to a real modal dialog", () => {
    const { container } = render(
      <>
        <Paged page={ROWS.slice(0, 2)} />
        <div role="dialog" data-slot="toast">
          Queued replay
        </div>
      </>
    )
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(
      screen.getByRole("table", { name: "Rows" })
    ).toHaveAttribute("data-select-mode", "true")

    fireEvent.keyDown(document.body, { key: "Escape" })
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0)

    // With a non-toast dialog open, Escape leaves Select Mode intact for the dialog.
    const modal = document.createElement("div")
    modal.setAttribute("role", "dialog")
    document.body.appendChild(modal)
    try {
      fireEvent.contextMenu(container.querySelector("tbody tr")!)
      expect(
        screen.getByRole("table", { name: "Rows" })
      ).toHaveAttribute("data-select-mode", "true")
      fireEvent.keyDown(document.body, { key: "Escape" })
      expect(
        screen.getByRole("table", { name: "Rows" })
      ).toHaveAttribute("data-select-mode", "true")
    } finally {
      modal.remove()
    }
  })

  it("C1-8: ignores stale async Select all N responses after filter change, Done/Escape, Clear, manual change, or superseding request", async () => {
    function deferred<T>() {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((res) => {
        resolve = res
      })
      return { promise, resolve }
    }

    // 1) Filter changes while Select all N is in flight (with selection non-empty).
    const req1 = deferred<string[]>()
    let signal1: AbortSignal | undefined
    const ids1 = vi.fn((signal?: AbortSignal) => {
      signal1 = signal
      return req1.promise
    })

    const { container, rerender } = render(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-a"
        selectAll={{ count: 4, ids: ids1 }}
      />
    )
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    fireEvent.click(menuItem("Select all 4"))
    expect(ids1).toHaveBeenCalledTimes(1)
    expect(signal1?.aborted).toBe(false)

    // Filter changes before req1 resolves: signal aborts and stale IDs are discarded.
    rerender(
      <Paged
        page={ROWS.slice(2)}
        resetKey="filter-b"
        selectAll={{ count: 2, ids: ids1 }}
      />
    )
    expect(signal1?.aborted).toBe(true)
    await act(async () => {
      req1.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(chip()).toHaveTextContent("Select rows")
    expect(checked("gamma")).toBe("false")
    expect(checked("delta")).toBe("false")

    // 2) Filter changes while Select all N is in flight starting from 0 selected rows.
    const req2 = deferred<string[]>()
    let signal2: AbortSignal | undefined
    const ids2 = vi.fn((signal?: AbortSignal) => {
      signal2 = signal
      return req2.promise
    })
    rerender(
      <Paged
        page={ROWS.slice(2)}
        resetKey="filter-b"
        selectAll={{ count: 2, ids: ids2 }}
      />
    )
    fireEvent.click(menuItem("Select all 2"))
    expect(signal2?.aborted).toBe(false)
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{ count: 2, ids: ids2 }}
      />
    )
    expect(signal2?.aborted).toBe(true)
    await act(async () => {
      req2.resolve(["gamma", "delta"])
      await Promise.resolve()
    })
    expect(chip()).toHaveTextContent("Select rows")

    // 3) Exiting Select Mode via Done while Select all N is in flight must not re-open BulkBar.
    const req3 = deferred<string[]>()
    let signal3: AbortSignal | undefined
    const ids3 = vi.fn((signal?: AbortSignal) => {
      signal3 = signal
      return req3.promise
    })
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{ count: 4, ids: ids3 }}
      />
    )
    fireEvent.click(menuItem("Select all 4"))
    expect(signal3?.aborted).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    expect(signal3?.aborted).toBe(true)
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull()
    await act(async () => {
      req3.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull()
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0)

    // 4) Clear selection or a newer row toggle / Select this page invalidates an in-flight request.
    const req4 = deferred<string[]>()
    let signal4: AbortSignal | undefined
    const ids4 = vi.fn((signal?: AbortSignal) => {
      signal4 = signal
      return req4.promise
    })
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{ count: 4, ids: ids4 }}
      />
    )
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    fireEvent.click(menuItem("Select all 4"))
    expect(signal4?.aborted).toBe(false)
    fireEvent.click(box("beta"))
    expect(signal4?.aborted).toBe(true)
    await act(async () => {
      req4.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(chip()).toHaveTextContent("2 rows selected")

    // 5) A newer Select all N supersedes an earlier in-flight one.
    const req5a = deferred<string[]>()
    const req5b = deferred<string[]>()
    let call = 0
    const ids5 = vi.fn(() => (++call === 1 ? req5a.promise : req5b.promise))
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{ count: 4, ids: ids5 }}
      />
    )
    fireEvent.click(menuItem("Select all 4"))
    fireEvent.click(menuItem("Select all 4"))
    await act(async () => {
      req5b.resolve(["alpha", "beta", "gamma"])
      await Promise.resolve()
    })
    await act(async () => {
      req5a.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(chip()).toHaveTextContent("3 rows selected · 1 on another page")

    // 6) Escape exiting Select Mode and Clear selection also invalidate in-flight requests.
    const req6 = deferred<string[]>()
    let signal6: AbortSignal | undefined
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{
          count: 4,
          ids: (signal) => {
            signal6 = signal
            return req6.promise
          },
        }}
      />
    )
    fireEvent.click(menuItem("Select all 4"))
    expect(signal6?.aborted).toBe(false)
    pick("Clear selection")
    expect(signal6?.aborted).toBe(true)
    await act(async () => {
      req6.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(chip()).toHaveTextContent("Select rows")

    const req7 = deferred<string[]>()
    let signal7: AbortSignal | undefined
    rerender(
      <Paged
        page={ROWS.slice(0, 2)}
        resetKey="filter-c"
        selectAll={{
          count: 4,
          ids: (signal) => {
            signal7 = signal
            return req7.promise
          },
        }}
      />
    )
    fireEvent.click(menuItem("Select all 4"))
    expect(signal7?.aborted).toBe(false)
    fireEvent.keyDown(document.body, { key: "Escape" })
    expect(signal7?.aborted).toBe(true)
    await act(async () => {
      req7.resolve(ROWS.map((r) => r.name))
      await Promise.resolve()
    })
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull()
  })
})
