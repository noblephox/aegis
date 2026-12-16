import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}))

import { BulkButton } from "@/components/kit/bulk-bar"
import {
  FilterBar,
  FilterField,
  FilterToggle,
} from "@/components/kit/filter-bar"
import { Freshness } from "@/components/kit/freshness"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import { MultiSelect } from "@/components/kit/multi-select"
import { PageHeader } from "@/components/kit/page-header"
import { PageSizeSelect, Pager } from "@/components/kit/pager"
import { SearchInput } from "@/components/kit/search-input"
import { SelectField } from "@/components/kit/select-field"
import { useRowSelection } from "@/hooks/use-row-selection"

type Row = { name: string }
const ROWS: Row[] = [{ name: "alpha" }, { name: "beta" }, { name: "gamma" }]
const columns: ListColumn<Row>[] = [
  { id: "name", header: "Name", cell: (r) => r.name },
]

function Table({ rows = ROWS }: { rows?: Row[] }) {
  const selection = useRowSelection()
  return (
    <ListTable
      label="Rows"
      columns={columns}
      rows={rows}
      getRowId={(r) => r.name}
      columnsKey="test-rows"
      selection={selection}
      selectLabel={(r) => `Select ${r.name}`}
      bulkActions={() => <BulkButton onClick={() => {}}>Pause</BulkButton>}
      empty="none"
      filters={
        <FilterBar
          search={
            <SearchInput
              aria-label="Search rows"
              value=""
              onChange={() => {}}
            />
          }
        />
      }
      pager={
        <Pager
          steady
          total={rows.length}
          offset={0}
          count={rows.length}
          hasPrev={false}
          hasNext={false}
          onPrev={() => {}}
          onNext={() => {}}
        />
      }
    />
  )
}

describe("Pager", () => {
  const base = {
    offset: 0,
    count: 20,
    onPrev: () => {},
    onNext: () => {},
  }

  it("is the count when paged: the range and two arrows, no summary", () => {
    const { container } = render(
      <Pager
        {...base}
        total={142}
        hasPrev={false}
        hasNext
        summary="142 items"
      />
    )
    expect(
      screen.getByText("1–20 of 142", { selector: '[aria-live="polite"]' })
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Previous" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
    expect(container.querySelector('[data-slot="table-summary"]')).toBeNull()
  })

  it("shows the summary in its place when everything fits on one page", () => {
    const { container } = render(
      <Pager
        {...base}
        count={8}
        total={8}
        hasPrev={false}
        hasNext={false}
        summary="8 items"
      />
    )
    expect(container.querySelector("[data-pager]")).toBeNull()
    expect(
      container.querySelector('[data-slot="table-summary"]')
    ).toHaveTextContent("8 items")
  })

  it("steady: keeps the range and both arrows on one page, disabled", () => {
    const { container } = render(
      <Pager
        {...base}
        steady
        count={8}
        total={8}
        hasPrev={false}
        hasNext={false}
      />
    )
    expect(container.querySelector("[data-pager]")).not.toBeNull()
    expect(
      screen.getByText("1–8 of 8", { selector: '[aria-live="polite"]' })
    ).toBeInTheDocument()
    for (const name of ["Previous", "Next"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    }
  })

  it("steady: keeps its shape for an empty result too", () => {
    render(
      <Pager
        {...base}
        steady
        count={0}
        total={0}
        hasPrev={false}
        hasNext={false}
      />
    )
    expect(
      screen.getByText("0 of 0", { selector: '[aria-live="polite"]' })
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Next" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
  })

  it("flanks the range symmetrically with Previous on the left and Next on the right", () => {
    const { container } = render(
      <Pager {...base} total={142} hasPrev={false} hasNext />
    )
    const nav = container.querySelector("[data-pager]")!
    expect(nav.firstElementChild).toBe(
      screen.getByRole("button", { name: "Previous" })
    )
    expect(nav.children[1]).toHaveTextContent("1–20 of 142")
    expect(nav.lastElementChild).toBe(
      screen.getByRole("button", { name: "Next" })
    )
  })

  it("PageSizeSelect displays the active page size and calls onChange with the chosen size", () => {
    const onChange = vi.fn()
    render(<PageSizeSelect value={20} onChange={onChange} />)
    const trigger = screen.getByRole("combobox", { name: "Rows per page" })
    expect(trigger).toHaveTextContent("20 / page")
    fireEvent.click(trigger)
    const option = screen.getByRole("option", { name: "50 / page" })
    fireEvent.pointerDown(option)
    fireEvent.mouseUp(option)
    fireEvent.click(option)
    expect(onChange).toHaveBeenCalledWith(50)
  })

  it("switches pages on ArrowLeft/ArrowRight unless focused inside an input", () => {
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <div>
        <input aria-label="Search" />
        <Pager
          total={48}
          offset={15}
          count={15}
          hasPrev
          hasNext
          onPrev={onPrev}
          onNext={onNext}
        />
      </div>
    )
    fireEvent.keyDown(window, { key: "ArrowRight" })
    expect(onNext).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window, { key: "ArrowLeft" })
    expect(onPrev).toHaveBeenCalledTimes(1)

    // Typing arrows inside an input must not paginate.
    const input = screen.getByLabelText("Search")
    input.focus()
    fireEvent.keyDown(input, { key: "ArrowRight" })
    fireEvent.keyDown(input, { key: "ArrowLeft" })
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(onPrev).toHaveBeenCalledTimes(1)
  })

  it("keeps ArrowLeft/ArrowRight working immediately after changing PageSizeSelect", () => {
    const onPrev = vi.fn()
    const onNext = vi.fn()
    const onSizeChange = vi.fn()
    render(
      <div>
        <Pager
          total={48}
          offset={10}
          count={10}
          hasPrev
          hasNext
          onPrev={onPrev}
          onNext={onNext}
        />
        <PageSizeSelect value={20} onChange={onSizeChange} />
      </div>
    )
    const trigger = screen.getByRole("combobox", { name: "Rows per page" })
    fireEvent.click(trigger)
    const option = screen.getByRole("option", { name: "10 / page" })
    fireEvent.pointerDown(option)
    fireEvent.mouseUp(option)
    fireEvent.click(option)
    expect(onSizeChange).toHaveBeenCalledWith(10)

    // Focus stays on the closed combobox trigger and Base UI keeps a closed
    // listbox in the DOM — arrow keys must still switch pages.
    trigger.focus()
    fireEvent.keyDown(trigger, { key: "ArrowRight" })
    fireEvent.keyDown(trigger, { key: "ArrowLeft" })
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(onPrev).toHaveBeenCalledTimes(1)
  })

  it("keeps aria-live='polite' outside the jump button as a sibling sr-only span inside nav", () => {
    const { container } = render(
      <Pager
        total={142}
        offset={0}
        count={20}
        page={1}
        pageSize={20}
        hasPrev={false}
        hasNext
        onPrev={() => {}}
        onNext={() => {}}
        onPageChange={() => {}}
      />
    )
    const nav = container.querySelector<HTMLElement>('[data-slot="pager"]')!
    const jumpBtn = nav.querySelector<HTMLButtonElement>("[data-pager-jump]")!
    expect(jumpBtn).not.toBeNull()
    expect(jumpBtn.querySelector("[aria-live]")).toBeNull()
    const live = nav.querySelector<HTMLElement>(
      ':scope > span.sr-only[aria-live="polite"]'
    )
    expect(live).not.toBeNull()
    expect(live).toHaveTextContent("1–20 of 142")
  })

  it("defers scroll compensation while loading=true and compensates once loading clears", () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect
    let footTop = 500
    HTMLElement.prototype.getBoundingClientRect = function () {
      const top = this.dataset?.slot === "table-foot" ? footTop : 0
      return {
        top,
        bottom: top + 32,
        left: 0,
        right: 600,
        width: 600,
        height: 32,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }
    }
    try {
      const scrollHost = document.documentElement
      scrollHost.scrollTop = 200
      const onNext = vi.fn()
      const { rerender } = render(
        <div data-slot="table-foot">
          <Pager
            total={60}
            offset={0}
            count={20}
            hasPrev={false}
            hasNext
            loading={false}
            onPrev={() => {}}
            onNext={onNext}
          />
        </div>
      )

      fireEvent.click(screen.getByRole("button", { name: "Next" }))
      expect(onNext).toHaveBeenCalledTimes(1)

      // Slice updates while loading is still true: do NOT consume anchor yet.
      footTop = 620
      rerender(
        <div data-slot="table-foot">
          <Pager
            total={60}
            offset={20}
            count={20}
            hasPrev
            hasNext
            loading={true}
            onPrev={() => {}}
            onNext={onNext}
          />
        </div>
      )
      expect(scrollHost.scrollTop).toBe(200)

      // Loading finishes: anchor is consumed now and scrollTop shifts by +120.
      rerender(
        <div data-slot="table-foot">
          <Pager
            total={60}
            offset={20}
            count={20}
            hasPrev
            hasNext
            loading={false}
            onPrev={() => {}}
            onNext={onNext}
          />
        </div>
      )
      expect(scrollHost.scrollTop).toBe(320)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect
    }
  })

  it("also defers scroll compensation while surrounding table[aria-busy='true'] is set without loading prop", async () => {
    const origRect = HTMLElement.prototype.getBoundingClientRect
    let footTop = 500
    HTMLElement.prototype.getBoundingClientRect = function () {
      const top = this.dataset?.slot === "table-foot" ? footTop : 0
      return {
        top,
        bottom: top + 32,
        left: 0,
        right: 600,
        width: 600,
        height: 32,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }
    }
    try {
      const scrollHost = document.documentElement
      scrollHost.scrollTop = 100
      const { rerender } = render(
        <div data-slot="list-table">
          <div className="surface">
            <table aria-busy={undefined}>
              <tbody />
            </table>
          </div>
          <div data-slot="table-foot">
            <Pager
              total={60}
              offset={0}
              count={20}
              hasPrev={false}
              hasNext
              onPrev={() => {}}
              onNext={() => {}}
            />
          </div>
        </div>
      )

      fireEvent.click(screen.getByRole("button", { name: "Next" }))

      // Table becomes aria-busy="true" while offset updates; do not consume yet.
      footTop = 580
      rerender(
        <div data-slot="list-table">
          <div className="surface">
            <table aria-busy="true">
              <tbody />
            </table>
          </div>
          <div data-slot="table-foot">
            <Pager
              total={60}
              offset={20}
              count={20}
              hasPrev
              hasNext
              onPrev={() => {}}
              onNext={() => {}}
            />
          </div>
        </div>
      )
      expect(scrollHost.scrollTop).toBe(100)

      // aria-busy clears without changing sliceKey -> MutationObserver fires compensate().
      rerender(
        <div data-slot="list-table">
          <div className="surface">
            <table aria-busy={undefined}>
              <tbody />
            </table>
          </div>
          <div data-slot="table-foot">
            <Pager
              total={60}
              offset={20}
              count={20}
              hasPrev
              hasNext
              onPrev={() => {}}
              onNext={() => {}}
            />
          </div>
        </div>
      )
      await Promise.resolve()
      expect(scrollHost.scrollTop).toBe(180)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect
    }
  })
})

describe("ListTable layout, right-click menus and bottom pager", () => {
  it("keeps the top surface filters-only, puts the pager tightly below the table, and opens Columns via header right-click", () => {
    const { container } = render(<Table />)
    const strip = container.querySelector<HTMLElement>(
      '[data-slot="table-strip"]'
    )!
    const surface = container.querySelector<HTMLElement>(".surface")!
    const foot = container.querySelector<HTMLElement>('[data-slot="table-foot"]')!
    expect(surface).not.toContainElement(strip)
    expect(surface).not.toContainElement(foot)

    // Top surface holds ONLY filters (no pager, no Select button, no Columns button).
    expect(strip.querySelector('[data-slot="table-filters"]')).not.toBeNull()
    expect(strip.querySelector('[data-slot="search-input"]')).not.toBeNull()
    expect(strip.querySelector('[data-slot="pager"]')).toBeNull()
    expect(strip.querySelector('[data-slot="select-mode-toggle"]')).toBeNull()
    expect(strip.querySelector('[data-slot="columns-trigger"]')).toBeNull()

    // Bottom footer sits outside the table card with the pager flush right.
    const pager = foot.querySelector<HTMLElement>('[data-slot="pager"]')!
    expect(pager).toHaveAttribute("data-pager", "bottom")
    expect(pager).toHaveTextContent("1–3 of 3")

    // Right-clicking the table header opens the columns-only context menu.
    expect(
      document.querySelector('[data-slot="dropdown-menu-content"][data-columns-menu]')
    ).toBeNull()
    const thead = surface.querySelector("thead")!
    fireEvent.contextMenu(thead, { clientX: 120, clientY: 120 })
    const menu = document.querySelector<HTMLElement>(
      '[data-slot="dropdown-menu-content"][data-columns-menu]'
    )!
    expect(menu).not.toBeNull()
    expect(menu).toHaveTextContent("Show columns")
    expect(menu).toHaveTextContent("Name")
    expect(menu).not.toHaveTextContent("Sort")
    expect(menu).not.toHaveTextContent("Row density")
  })

  it("enters Select Mode and selects the row on right-click, and exits with Done in the BulkBar footer", () => {
    const { container } = render(<Table />)
    expect(screen.queryByRole("checkbox", { name: "Select alpha" })).toBeNull()
    const firstRow = container.querySelector("tbody tr")!
    fireEvent.contextMenu(firstRow)

    expect(
      screen.getByRole("checkbox", { name: "Select alpha" })
    ).toHaveAttribute("aria-checked", "true")
    const bar = document.querySelector<HTMLElement>('[data-slot="bulk-bar"]')!
    expect(bar).toHaveAttribute("data-variant", "footer")
    expect(bar).toHaveTextContent("1 row selected")

    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    expect(screen.queryByRole("checkbox", { name: "Select alpha" })).toBeNull()
  })

  it("opens the footer BulkBar without touching the top filters or bottom pager", () => {
    const { container } = render(<Table />)
    const strip = container.querySelector<HTMLElement>(
      '[data-slot="table-strip"]'
    )!
    const foot = container.querySelector<HTMLElement>('[data-slot="table-foot"]')!
    expect(document.querySelector('[data-slot="bulk-bar"]')).toBeNull()

    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    const bar = document.querySelector<HTMLElement>('[data-slot="bulk-bar"]')!
    expect(bar).toHaveAttribute("data-variant", "footer")
    expect(bar).toHaveTextContent("1 row selected")
    expect(
      screen.getByRole("button", { name: "Pause" }).parentElement
    ).not.toHaveAttribute("inert")
    // Filters and bottom pager stay untouched.
    expect(strip).not.toHaveAttribute("hidden")
    expect(foot.querySelector('[data-slot="pager"]')).not.toBeNull()

    fireEvent.click(bar.querySelector('[data-slot="bulk-select"]')!)
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear selection" }))
    expect(bar).toHaveTextContent("Select rows")
    expect(
      screen.getByRole("button", { name: "Pause" }).parentElement
    ).toHaveAttribute("inert")

    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    expect(
      document.querySelector('[data-slot="bulk-bar"][data-state="open"]')
    ).toBeNull()
  })

  it("keeps filters visible when no rows match", () => {
    const { container } = render(<Table rows={[]} />)
    const strip = container.querySelector<HTMLElement>(
      '[data-slot="table-strip"]'
    )!
    expect(strip.querySelector('[data-slot="table-filters"]')).not.toBeNull()
  })

  it("supports keyboard/touch TableFooter triggers, Shift+F10 shortcuts, and ColumnsContextMenu keyboard navigation & focus restore", async () => {
    const multiCols: ListColumn<Row>[] = [
      { id: "name", header: "Name", cell: (r) => r.name, hideable: false },
      { id: "colA", header: "Col A", cell: () => "a" },
      { id: "colB", header: "Col B", cell: () => "b" },
    ]
    function MultiColTable() {
      const selection = useRowSelection()
      return (
        <ListTable
          label="Rows"
          columns={multiCols}
          rows={ROWS}
          getRowId={(r) => r.name}
          columnsKey="test-kbd-cols"
          defaultHidden={["colB"]}
          selection={selection}
          selectLabel={(r) => `Select ${r.name}`}
          bulkActions={() => <BulkButton onClick={() => {}}>Pause</BulkButton>}
          empty="none"
        />
      )
    }

    const { container } = render(<MultiColTable />)
    const foot = container.querySelector<HTMLElement>('[data-slot="table-foot"]')!
    const colsBtn = foot.querySelector<HTMLButtonElement>(
      '[data-slot="table-foot-columns"]'
    )!
    const selectBtn = foot.querySelector<HTMLButtonElement>(
      '[data-slot="table-foot-select"]'
    )!
    expect(colsBtn).toHaveClass(
      "sr-only",
      "focus-visible:not-sr-only",
      "focus-visible:h-8",
      "pointer-coarse:not-sr-only",
      "pointer-coarse:h-10"
    )
    expect(selectBtn).toHaveClass(
      "sr-only",
      "focus-visible:not-sr-only",
      "focus-visible:h-8",
      "pointer-coarse:not-sr-only",
      "pointer-coarse:h-10"
    )

    // Footer Columns trigger opens ColumnsContextMenu, focuses first enabled checkbox,
    // supports ArrowDown/ArrowUp/Home/End/Tab trapping, and restores focus on Escape.
    colsBtn.focus()
    fireEvent.click(colsBtn)
    const menu = document.querySelector<HTMLElement>(
      '[data-slot="dropdown-menu-content"][data-columns-menu]'
    )!
    expect(menu).not.toBeNull()
    expect(menu).not.toHaveTextContent("Reset")
    const checkboxes = Array.from(
      menu.querySelectorAll<HTMLElement>(
        '[role="checkbox"]:not([aria-disabled="true"]):not([data-disabled])'
      )
    )
    expect(checkboxes).toHaveLength(2)
    // Walking it by keyboard is checked in a browser (e2e/popups.spec.ts):
    // this DOM has no :focus-visible.

    // Unhiding the defaultHidden column surfaces the "Default columns" reset pill in TableFooter.
    fireEvent.click(checkboxes[1])
    const resetPill = foot.querySelector<HTMLButtonElement>(
      '[data-slot="columns-hidden-pill"]'
    )!
    expect(resetPill).not.toBeNull()
    expect(resetPill).toHaveTextContent("Default columns")
    expect(resetPill).toHaveAttribute("title", "Reset columns to default")

    // Pressing Escape closes the menu and restores focus to the opener.
    fireEvent.keyDown(menu, { key: "Escape" })
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="dropdown-menu-content"][data-columns-menu]')
      ).toBeNull()
    )
    await waitFor(() => expect(document.activeElement).toBe(colsBtn))

    // Clicking the reset pill restores defaultHidden and clears customised state.
    fireEvent.click(resetPill)
    expect(
      foot.querySelector('[data-slot="columns-hidden-pill"][data-state="open"]')
    ).toBeNull()
    await waitFor(() =>
      expect(foot.querySelector('[data-slot="columns-hidden-pill"]')).toBeNull()
    )

    // Shift+F10 on TableHeader opens ColumnsContextMenu; outside click closes and restores focus.
    const thead = container.querySelector("thead")!
    colsBtn.focus()
    fireEvent.keyDown(thead, { key: "F10", shiftKey: true })
    expect(
      document.querySelector('[data-slot="dropdown-menu-content"][data-columns-menu]')
    ).not.toBeNull()
    fireEvent.pointerDown(document.body)
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="dropdown-menu-content"][data-columns-menu]')
      ).toBeNull()
    )
    await waitFor(() => expect(document.activeElement).toBe(colsBtn))

    // Shift+F10 on a selectable row enters Select Mode and selects that row.
    const firstRow = container.querySelector("tbody tr")!
    fireEvent.keyDown(firstRow, { key: "F10", shiftKey: true })
    expect(
      screen.getByRole("checkbox", { name: "Select alpha" })
    ).toHaveAttribute("aria-checked", "true")
    fireEvent.click(selectBtn)
    expect(screen.queryByRole("checkbox", { name: "Select alpha" })).toBeNull()
  })

  it("invokes rowEvents.onContextMenu instead of entering Select Mode when not in Select Mode", () => {
    const onRowMenu = vi.fn((event: React.MouseEvent) => event.preventDefault())
    function RowMenuTable() {
      const selection = useRowSelection()
      return (
        <ListTable
          label="Rows"
          columns={columns}
          rows={ROWS}
          getRowId={(r) => r.name}
          selection={selection}
          selectLabel={(r) => `Select ${r.name}`}
          rowEvents={() => ({ onContextMenu: onRowMenu })}
          bulkActions={() => <BulkButton onClick={() => {}}>Pause</BulkButton>}
          empty="none"
        />
      )
    }

    const { container } = render(<RowMenuTable />)
    const firstRow = container.querySelector("tbody tr")!
    fireEvent.contextMenu(firstRow)
    expect(onRowMenu).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("checkbox", { name: "Select alpha" })).toBeNull()

    // Once in Select Mode (e.g. via footer Select trigger), right-click toggles selection instead.
    fireEvent.click(
      container.querySelector('[data-slot="table-foot-select"]')!
    )
    fireEvent.contextMenu(firstRow)
    expect(onRowMenu).toHaveBeenCalledTimes(1)
    expect(
      screen.getByRole("checkbox", { name: "Select alpha" })
    ).toHaveAttribute("aria-checked", "true")
  })
})

describe("FilterBar pills", () => {
  function Bar({
    states = [],
    owner = null,
    errors = false,
    onClear = () => {},
    onClearStates = () => {},
    onErrors = () => {},
  }: {
    states?: string[]
    owner?: string | null
    errors?: boolean
    onClear?: () => void
    onClearStates?: () => void
    onErrors?: (checked: boolean) => void
  }) {
    return (
      <FilterBar onClear={onClear}>
        <FilterField
          id="state"
          label="State"
          active={states.length > 0}
          onClear={onClearStates}
        >
          <MultiSelect
            id="state"
            labelledBy="state-label"
            value={states}
            onChange={() => {}}
            options={[
              { value: "failed", label: "Failed" },
              { value: "done", label: "Done" },
            ]}
          />
        </FilterField>
        <FilterField id="owner" label="Owner" active={owner !== null}>
          <SelectField
            id="owner"
            labelledBy="owner-label"
            value={owner ?? "all"}
            onValueChange={() => {}}
            options={[
              { value: "all", label: "All owners" },
              { value: "billing", label: "billing" },
            ]}
          />
        </FilterField>
        <FilterToggle id="errors" checked={errors} onCheckedChange={onErrors}>
          Has errors
        </FilterToggle>
      </FilterBar>
    )
  }
  const pillOf = (id: string) =>
    document
      .getElementById(id)!
      .closest<HTMLElement>('[data-slot="filter-field"]')!

  it("names an unset filter by its label: no label above, no placeholder, no ×", () => {
    const { container } = render(<Bar />)
    const state = document.getElementById("state")!
    expect(state).toHaveTextContent("State")
    expect(state).toHaveAccessibleName("State")
    // The "All owners" option is not what an unset pill reads as.
    expect(document.getElementById("owner")).toHaveTextContent("Owner")
    expect(document.getElementById("state-label")).toHaveClass("sr-only")
    expect(container.querySelector('[data-slot="filter-clear"]')).toBeNull()
    expect(container.querySelector('[data-slot="filter-reset"]')).toBeNull()
  })

  it("shows the value in the same pill when set, grows freely from a 104px min-floor, and keeps dropdowns free of Clear / Select all footers", () => {
    const onClearStates = vi.fn()
    const { container } = render(
      <Bar states={["failed", "done"]} onClearStates={onClearStates} />
    )
    const pill = pillOf("state")
    expect(pill).toHaveAttribute("data-active", "true")
    expect(pill).toHaveClass("min-w-[104px]")
    expect(pill).not.toHaveClass("max-w-52")
    expect(pill).toHaveTextContent("Failed")
    expect(pill).toHaveTextContent("+1")
    expect(document.getElementById("state")).toHaveAccessibleName(
      "State: Failed +1"
    )

    // Opens the dropdown with left checkboxes and no Select all / Clear footer.
    fireEvent.click(document.getElementById("state")!)
    const menu = document.querySelector<HTMLElement>('[data-slot="select-content"]')!
    // Two options, no search: the list fits them, floored at the pill.
    expect(menu).toHaveClass("w-max", "min-w-(--anchor-width)")
    expect(menu.querySelectorAll('[data-slot="option-checkbox"]')).toHaveLength(2)
    expect(
      menu.querySelectorAll('[data-slot="option-checkbox"][data-checked="true"]')
    ).toHaveLength(2)
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Clear state" })).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Clear State filter" }))
    expect(onClearStates).toHaveBeenCalledTimes(1)
    // One filter set is enough for Reset to show.
    expect(container.querySelector('[data-slot="filter-reset"]')).not.toBeNull()
  })

  it("shows search when >6 options and adds scrollbar gutter when >7 options", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      value: `opt-${i + 1}`,
      label: `Option ${i + 1}`,
      count: i + 1,
    }))
    render(
      <FilterBar>
        <FilterField id="many" label="Owner" active={false} onClear={() => {}}>
          <MultiSelect
            id="many"
            labelledBy="many-label"
            value={[]}
            onChange={() => {}}
            options={many}
          />
        </FilterField>
      </FilterBar>
    )
    fireEvent.click(document.getElementById("many")!)
    expect(
      screen.getByRole("searchbox", { name: "Search owner" })
    ).toBeInTheDocument()
    const scroller = document.querySelector<HTMLElement>(
      '[data-slot="select-content"] [data-slot="fade-scroll"]'
    )!
    expect(scroller).toHaveAttribute("data-scrollable", "true")
    expect(scroller).toHaveClass("pr-2.5")
  })

  it("draws a yes/no filter as a checkbox pill: a box to tick, no × and no icon swap", () => {
    const onErrors = vi.fn()
    const { container, rerender } = render(<Bar onErrors={onErrors} />)
    const pill = container.querySelector<HTMLElement>(
      '[data-slot="filter-toggle"]'
    )!
    expect(pill.tagName).toBe("LABEL")
    const box = screen.getByRole("checkbox", { name: "Has errors" })
    expect(pill).toContainElement(box)
    expect(box).toHaveAttribute("aria-checked", "false")
    fireEvent.click(box)
    expect(onErrors).toHaveBeenCalledWith(true)

    rerender(<Bar errors onErrors={onErrors} />)
    expect(
      screen.getByRole("checkbox", { name: "Has errors" })
    ).toHaveAttribute("aria-checked", "true")
    expect(pill).toHaveAttribute("data-active", "true")
    expect(pill.querySelector('[data-slot="filter-clear"]')).toBeNull()
  })

  it("offers Reset once any filter is set", () => {
    const onClear = vi.fn()
    const { rerender } = render(<Bar onClear={onClear} />)
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull()
    rerender(<Bar errors onClear={onClear} />)
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })
})

describe("PageHeader", () => {
  it("puts the freshness line under the title, not on its row or under the actions", () => {
    const { container } = render(
      <PageHeader
        title="Activity"
        freshness={<Freshness updatedAt={null} onRefresh={() => {}} />}
        actions={<button type="button">New</button>}
      />
    )
    const status = container.querySelector<HTMLElement>(
      '[data-slot="page-status"]'
    )!
    const heading = screen.getByRole("heading", { name: "Activity" })
    expect(status.parentElement).not.toBe(heading.parentElement)
    expect(status.className).toContain("row-start-2")
    expect(
      container.querySelector('[data-slot="page-actions"]')
    ).not.toContainElement(status)
  })
})
