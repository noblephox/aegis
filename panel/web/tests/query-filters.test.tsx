import * as React from "react"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { FilterSheetContext } from "@/components/kit/filter-bar"
import {
  QueryFilters,
  type QueryFilterField,
} from "@/components/kit/query-filters"
import {
  coerceValues,
  compileClientFilter,
  computeFieldFacetCounts,
  negateRule,
  parseFilterRules,
  serializeFilterRules,
  type FilterRule,
} from "@/lib/filter-engine"

type DemoRow = {
  id: string
  name: string
  status: "active" | "degraded" | "paused"
  cpu: number
  owner: string | null
  tags: string[]
}

const ROWS: DemoRow[] = [
  {
    id: "1",
    name: "ledger-core",
    status: "active",
    cpu: 42,
    owner: "Ada, Ops",
    tags: ["prod", "eu"],
  },
  {
    id: "2",
    name: "billing-sync",
    status: "degraded",
    cpu: 88,
    owner: "Grace",
    tags: ["prod", "us"],
  },
  {
    id: "3",
    name: "nightly-export",
    status: "paused",
    cpu: 12,
    owner: null,
    tags: ["batch"],
  },
]

const FIELDS: QueryFilterField<DemoRow>[] = [
  {
    id: "status",
    label: "Status",
    kind: "select",
    options: [
      { value: "active", label: "Active", dotClass: "bg-ok" },
      { value: "degraded", label: "Degraded", dotClass: "bg-warn" },
      { value: "paused", label: "Paused", dotClass: "bg-muted-foreground" },
    ],
  },
  {
    id: "cpu",
    label: "CPU",
    kind: "number",
    unit: "%",
  },
  {
    id: "owner",
    label: "Owner",
    kind: "text",
  },
]

function Harness({ initial = [] }: { initial?: FilterRule[] }) {
  const [rules, setRules] = React.useState<FilterRule[]>(initial)
  const filtered = React.useMemo(
    () => ROWS.filter(compileClientFilter(rules, FIELDS)),
    [rules]
  )
  return (
    <div>
      <QueryFilters
        fields={FIELDS}
        rules={rules}
        onChange={setRules}
        rows={ROWS}
      />
      <div data-testid="count">{filtered.length}</div>
    </div>
  )
}

afterEach(() => {
  cleanup()
})

describe("lib/filter-engine", () => {
  it("evaluates text, select, numeric range, and nullary operators", () => {
    const byStatus = compileClientFilter(
      [{ id: "r1", field: "status", operator: "is_not", values: ["paused"] }],
      FIELDS
    )
    expect(ROWS.filter(byStatus).map((r) => r.id)).toEqual(["1", "2"])

    const byCpuRange = compileClientFilter(
      [{ id: "r2", field: "cpu", operator: "between", values: ["40", "90"] }],
      FIELDS
    )
    expect(ROWS.filter(byCpuRange).map((r) => r.id)).toEqual(["1", "2"])

    const byEmptyOwner = compileClientFilter(
      [{ id: "r3", field: "owner", operator: "empty", values: [] }],
      FIELDS
    )
    expect(ROWS.filter(byEmptyOwner).map((r) => r.id)).toEqual(["3"])
  })

  it("coerces values across operator arity changes and negates semantically", () => {
    expect(coerceValues(["active", "degraded"], "single")).toEqual(["active"])
    expect(coerceValues(["40", "90"], "single")).toEqual(["40"])
    expect(coerceValues(["active"], "none")).toEqual([])

    const negated = negateRule({
      id: "r1",
      field: "status",
      operator: "any_of",
      values: ["active", "degraded"],
    })
    expect(negated?.operator).toBe("none_of")
    expect(negated?.values).toEqual(["active", "degraded"])
  })

  it("serializes and parses values containing commas, colons, and pipes safely", () => {
    const rules: FilterRule[] = [
      { id: "r1", field: "owner", operator: "is", values: ["Ada, Ops"] },
      { id: "r2", field: "cpu", operator: "between", values: ["40", "90"] },
      { id: "r3", field: "owner", operator: "not_empty", values: [] },
    ]
    const encoded = serializeFilterRules(rules)
    const decoded = parseFilterRules(encoded, FIELDS)
    expect(decoded.map((r) => [r.field, r.operator, r.values])).toEqual([
      ["owner", "is", ["Ada, Ops"]],
      ["cpu", "between", ["40", "90"]],
      ["owner", "not_empty", []],
    ])
  })

  it("drops rules whose operator is not allowed by the field schema", () => {
    const restricted: QueryFilterField<DemoRow>[] = [
      { ...FIELDS[0] },
      { ...FIELDS[1], operators: ["gt", "gte", "lt", "lte", "between", "eq"] },
    ]
    const decoded = parseFilterRules(
      "cpu:neq:50;cpu:gt:50;status:gt:active;status:is:active",
      restricted
    )
    expect(decoded.map((r) => [r.field, r.operator, r.values])).toEqual([
      ["cpu", "gt", ["50"]],
      ["status", "is", ["active"]],
    ])
  })

  it("computes self-excluding cross-facet option counts", () => {
    const counts = computeFieldFacetCounts(
      ROWS,
      [{ id: "r1", field: "cpu", operator: "gt", values: ["30"] }],
      FIELDS[0],
      FIELDS
    )
    expect(counts).toEqual({ active: 1, degraded: 1 })
  })
})

describe("QueryFilters UI", () => {
  it("auto-advances Attribute -> Operator -> Value, shows facet counts, and filters rows", () => {
    render(<Harness />)
    expect(screen.getByTestId("count")).toHaveTextContent("3")

    // 1. Open Filters cascader and pick Status
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-slot="filters-add"]')!
    )
    fireEvent.click(screen.getByRole("option", { name: "Status" }))

    // 2. Incomplete chip mounts and Operator popover auto-opens
    const chip = document.querySelector('[data-slot="filter-chip"]')
    expect(chip).toHaveAttribute("data-incomplete", "true")
    fireEvent.click(screen.getByRole("option", { name: "is any of" }))

    // 3. Value popover auto-opens with live facet counts; multi-select stays open
    expect(chip).not.toHaveAttribute("data-incomplete")
    const activeOpt = screen.getByRole("option", { name: /Active.*1/ })
    fireEvent.click(activeOpt)
    expect(screen.getByTestId("count")).toHaveTextContent("1")

    // Stays open so a second click adds Degraded immediately
    const degradedOpt = screen.getByRole("option", { name: /Degraded.*1/ })
    fireEvent.click(degradedOpt)
    expect(screen.getByTestId("count")).toHaveTextContent("2")
  })

  it("omits Value segment for nullary operators and supports roving keyboard removal", () => {
    render(
      <Harness
        initial={[
          { id: "r1", field: "owner", operator: "empty", values: [] },
        ]}
      />
    )
    expect(screen.getByTestId("count")).toHaveTextContent("1")
    expect(document.querySelector('[data-slot="filter-value"]')).toBeNull()

    const chip = document.querySelector<HTMLElement>('[data-slot="filter-chip"]')
    expect(chip).not.toBeNull()
    chip!.focus()
    fireEvent.keyDown(chip!, { key: "Delete" })
    expect(document.querySelector('[data-slot="filter-chip"]')).toBeNull()
    expect(screen.getByTestId("count")).toHaveTextContent("3")
  })

  it("Reset clears every rule; zero-count options are ruled out only where they narrow", () => {
    render(
      <Harness
        initial={[
          { id: "r1", field: "cpu", operator: "gt", values: ["30"] },
          { id: "r2", field: "status", operator: "is", values: ["active"] },
        ]}
      />
    )
    expect(screen.getByTestId("count")).toHaveTextContent("1")
    fireEvent.click(screen.getByRole("button", { name: "Status value" }))
    // Paused has 0 rows under "CPU > 30": "is" cannot pick it.
    expect(screen.getByRole("option", { name: /Paused, 0/ })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }))
    expect(screen.getByTestId("count")).toHaveTextContent("3")
    expect(document.querySelector('[data-slot="filter-chip"]')).toBeNull()
  })

  it("hides Negate when the inverse operator is excluded by the field schema", () => {
    const restricted: QueryFilterField<DemoRow>[] = [
      {
        id: "cpu",
        label: "CPU",
        kind: "number",
        unit: "%",
        operators: ["gt", "lte", "eq"],
      },
    ]
    const eqRule: FilterRule = {
      id: "r1",
      field: "cpu",
      operator: "eq",
      values: ["42"],
    }
    expect(negateRule(eqRule, restricted[0])).toBeNull()
    expect(
      negateRule({ ...eqRule, operator: "gt" }, restricted[0])?.operator
    ).toBe("lte")

    const { unmount } = render(
      <QueryFilters fields={restricted} rules={[eqRule]} onChange={() => {}} />
    )
    fireEvent.click(screen.getByRole("button", { name: "CPU filter actions" }))
    expect(screen.queryByRole("menuitem", { name: "Negate" })).toBeNull()
    unmount()

    render(
      <QueryFilters
        fields={restricted}
        rules={[{ ...eqRule, operator: "gt" }]}
        onChange={() => {}}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "CPU filter actions" }))
    expect(screen.getByRole("menuitem", { name: "Negate" })).toBeInTheDocument()
  })

  it("auto-opens range editor in a 2-column grid and marks incomplete ranges when switching from single to between", () => {
    render(
      <Harness
        initial={[{ id: "r1", field: "cpu", operator: "gt", values: ["40"] }]}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "CPU condition" }))
    fireEvent.click(screen.getByRole("option", { name: "is between" }))

    const editor = document.querySelector<HTMLElement>(
      '[data-slot="filter-editor"]'
    )
    expect(editor).not.toBeNull()
    expect(editor!.firstElementChild).toHaveClass(
      "grid",
      "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
    )
    expect(screen.getByRole("button", { name: "CPU value" })).toHaveTextContent(
      "40 % – ..."
    )
  })

  it("moves focus to the Filters add button when removing the last chip via keyboard or action menu", async () => {
    const { unmount } = render(
      <Harness
        initial={[
          { id: "r1", field: "status", operator: "is", values: ["active"] },
        ]}
      />
    )
    const chip = document.querySelector<HTMLElement>('[data-slot="filter-chip"]')!
    chip.focus()
    fireEvent.keyDown(chip, { key: "Delete" })
    const addButton = document.querySelector<HTMLElement>(
      '[data-slot="filters-add"]'
    )!
    await waitFor(() => expect(document.activeElement).toBe(addButton))
    unmount()

    render(
      <Harness
        initial={[
          { id: "r1", field: "status", operator: "is", values: ["active"] },
        ]}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "Status filter actions" }))
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }))
    const addButtonAfterMenu = document.querySelector<HTMLElement>(
      '[data-slot="filters-add"]'
    )!
    await waitFor(() => expect(document.activeElement).toBe(addButtonAfterMenu))
  })

  it("always opens the operator picker before value even when defaultOperator is set, and keeps filter menu rounded when opened", () => {
    const withDefault: QueryFilterField<DemoRow>[] = [
      { ...FIELDS[0], defaultOperator: "is" },
    ]
    function DefaultHarness() {
      const [rules, setRules] = React.useState<FilterRule[]>([])
      return (
        <QueryFilters
          fields={withDefault}
          rules={rules}
          onChange={setRules}
          rows={ROWS}
        />
      )
    }
    render(<DefaultHarness />)
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-slot="filters-add"]')!
    )
    fireEvent.click(screen.getByRole("option", { name: "Status" }))

    const chip = document.querySelector('[data-slot="filter-chip"]')
    expect(chip).toHaveAttribute("data-incomplete", "true")
    expect(screen.getByRole("listbox", { name: "Status conditions" })).toBeInTheDocument()
    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull()

    // Clicking the chip actions menu keeps rounded-r-lg even when Base UI inserts trailing guards.
    const menuBtn = screen.getByRole("button", { name: "Status filter actions" })
    fireEvent.click(menuBtn)
    expect(menuBtn.className).toContain("rounded-r-lg")
    expect(menuBtn.className).not.toContain("rounded-none")
  })

  it("focuses the selected operator (and default operator when none is selected) on opening the operator picker", async () => {
    const { unmount } = render(
      <Harness
        initial={[
          { id: "r1", field: "status", operator: "is_not", values: ["paused"] },
        ]}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "Status condition" }))
    const selectedOption = screen.getByRole("option", { name: "is not" })
    await waitFor(() => expect(document.activeElement).toBe(selectedOption))
    unmount()

    const withDefault: QueryFilterField<DemoRow>[] = [
      { ...FIELDS[0], defaultOperator: "any_of" },
    ]
    function DefaultFocusHarness() {
      const [rules, setRules] = React.useState<FilterRule[]>([])
      return (
        <QueryFilters
          fields={withDefault}
          rules={rules}
          onChange={setRules}
          rows={ROWS}
        />
      )
    }
    render(<DefaultFocusHarness />)
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-slot="filters-add"]')!
    )
    fireEvent.click(screen.getByRole("option", { name: "Status" }))
    const defaultOption = screen.getByRole("option", { name: "is any of" })
    await waitFor(() => expect(document.activeElement).toBe(defaultOption))
  })

  it("keeps searchable OptionsEditor min-width, ClearButton, scrollable AddFilter, contiguous sheet chips, active hover, and non-trapping Tab", () => {
    const manyOptions = Array.from({ length: 10 }, (_, i) => ({
      value: `opt-${i + 1}`,
      label: `Group ${i + 1}`,
    }))
    const manyFields: QueryFilterField<DemoRow>[] = Array.from(
      { length: 10 },
      (_, i) => ({
        id: `f-${i + 1}`,
        label: `Field ${i + 1}`,
        kind: "select",
        options: manyOptions,
      })
    )
    const { unmount } = render(
      <QueryFilters
        fields={manyFields}
        rules={[
          { id: "r1", field: "f-1", operator: "any_of", values: ["opt-1"] },
        ]}
        onChange={() => {}}
      />
    )
    // AddFilter wraps >8 fields in WidgetScroll and provides ClearButton when searching.
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-slot="filters-add"]')!
    )
    const addPop = document.querySelector<HTMLElement>(
      '[data-slot="select-content"]'
    )!
    expect(addPop.querySelector('[data-slot="fade-scroll"]')).toHaveAttribute(
      "tabindex",
      "-1"
    )
    const addSearch = screen.getByRole("searchbox", {
      name: "Search attributes",
    })
    fireEvent.change(addSearch, { target: { value: "Field 2" } })
    expect(
      addPop.querySelector('[data-slot="clear-button"]')
    ).toHaveAttribute("tabindex", "0")
    fireEvent.click(addPop.querySelector('[data-slot="clear-button"]')!)
    expect(addSearch).toHaveValue("")
    fireEvent.keyDown(addPop, { key: "Escape" })

    // Active segment uses light-mode hover step distinct from bg-muted.
    const activeOp = screen.getByRole("button", { name: "Field 1 condition" })
    expect(activeOp.className).toContain("hover:bg-control-set-hover")

    // Operator popup (no search) does not trap Tab via preventDefault.
    fireEvent.click(activeOp)
    const opList = screen.getByRole("listbox", { name: "Field 1 conditions" })
    const tabEvt = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    opList.dispatchEvent(tabEvt)
    expect(tabEvt.defaultPrevented).toBe(false)
    fireEvent.keyDown(opList, { key: "Escape" })

    // Searchable OptionsEditor has 13rem floor and ClearButton.
    fireEvent.click(screen.getByRole("button", { name: "Field 1 value" }))
    const valPop = document.querySelector<HTMLElement>(
      '[data-slot="select-content"]'
    )!
    expect(valPop.className).toContain("min-w-[max(var(--anchor-width),13rem)]")
    const valSearch = screen.getByRole("searchbox", { name: "Search Field 1" })
    fireEvent.change(valSearch, { target: { value: "zzzz" } })
    expect(
      valPop.querySelector('[data-slot="clear-button"]')
    ).toHaveAttribute("tabindex", "0")
    unmount()

    // In mobile Filters sheet, chips without a value segment expand filter-operator contiguously.
    render(
      <FilterSheetContext value={true}>
        <QueryFilters
          fields={FIELDS}
          rules={[
            { id: "r1", field: "owner", operator: "empty", values: [] },
            { id: "r2", field: "status", operator: null, values: [] },
          ]}
          onChange={() => {}}
        />
      </FilterSheetContext>
    )
    const ops = document.querySelectorAll('[data-slot="filter-operator"]')
    const actions = document.querySelectorAll('[data-slot="filter-actions"]')
    expect(ops).toHaveLength(2)
    for (const op of ops) expect(op).toHaveClass("flex-1")
    for (const act of actions) expect(act).not.toHaveClass("ml-auto")
  })

  it("opens listbox triggers on ArrowDown and never traps Tab in searchable popups (P2-14, P2-15)", () => {
    const manyOptions = Array.from({ length: 10 }, (_, i) => ({
      value: `opt-${i + 1}`,
      label: `Group ${i + 1}`,
    }))
    const manyFields: QueryFilterField<DemoRow>[] = Array.from(
      { length: 10 },
      (_, i) => ({
        id: `f-${i + 1}`,
        label: `Field ${i + 1}`,
        kind: "select",
        options: manyOptions,
      })
    )
    render(
      <QueryFilters
        fields={manyFields}
        rules={[
          { id: "r1", field: "f-1", operator: "any_of", values: ["opt-1"] },
        ]}
        onChange={() => {}}
      />
    )

    // P2-14: ArrowDown opens closed Filters, filter-operator, and listbox filter-value triggers.
    const addTrigger = document.querySelector<HTMLElement>(
      '[data-slot="filters-add"]'
    )!
    fireEvent.keyDown(addTrigger, { key: "ArrowDown" })
    const addSearch = screen.getByRole("searchbox", {
      name: "Search attributes",
    })
    expect(addSearch).toBeInTheDocument()

    // P2-15: Tab in searchable AddFilter (empty and 0-match) is never prevented.
    const addEmptyTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    addSearch.dispatchEvent(addEmptyTab)
    expect(addEmptyTab.defaultPrevented).toBe(false)

    fireEvent.change(addSearch, { target: { value: "zzzz" } })
    const addZeroTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    addSearch.dispatchEvent(addZeroTab)
    expect(addZeroTab.defaultPrevented).toBe(false)
    fireEvent.keyDown(addSearch, { key: "Escape" })

    const opTrigger = screen.getByRole("button", { name: "Field 1 condition" })
    fireEvent.keyDown(opTrigger, { key: "ArrowDown" })
    const opList = screen.getByRole("listbox", { name: "Field 1 conditions" })
    expect(opList).toBeInTheDocument()
    fireEvent.keyDown(opList, { key: "Escape" })

    const valTrigger = screen.getByRole("button", { name: "Field 1 value" })
    fireEvent.keyDown(valTrigger, { key: "ArrowDown" })
    const valSearch = screen.getByRole("searchbox", { name: "Search Field 1" })
    expect(valSearch).toBeInTheDocument()

    // P2-15: Tab in searchable OptionsEditor (empty and 0-match) is never prevented.
    const valEmptyTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    valSearch.dispatchEvent(valEmptyTab)
    expect(valEmptyTab.defaultPrevented).toBe(false)

    fireEvent.change(valSearch, { target: { value: "zzzz" } })
    const valZeroTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    valSearch.dispatchEvent(valZeroTab)
    expect(valZeroTab.defaultPrevented).toBe(false)
  })
})
