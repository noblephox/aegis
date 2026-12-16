import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}))

import { BulkButton } from "@/components/kit/bulk-bar"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import { NameLine } from "@/components/kit/name-line"
import { RowMenu } from "@/components/kit/row-menu"
import { StatusBadge } from "@/components/kit/status-badge"
import { defaultSortOptions, nodeText } from "@/components/kit/table-core"
import { useRowSelection } from "@/hooks/use-row-selection"

type Row = { id: string; name: string; status: string; health: number }
const ROWS: Row[] = [
  { id: "a", name: "alert-router", status: "Healthy", health: 99 },
  { id: "b", name: "billing-rollup", status: "Failed", health: 41 },
]
const LOOK = (label: string) => ({ label, tone: "neutral" as const })

const listColumns: ListColumn<Row>[] = [
  {
    id: "status",
    header: "Status",
    cell: (row) => <StatusBadge look={LOOK(row.status)} />,
  },
  {
    id: "name",
    header: "Name",
    hideable: false,
    cell: (row) => (
      <NameLine mono wrap secondary="svc">
        {row.name}
      </NameLine>
    ),
  },
  {
    id: "health",
    header: "Health",
    align: "end",
    priority: 1,
    cell: (row) => `${row.health}%`,
  },
  {
    id: "region",
    header: "Region",
    priority: 3,
    cell: () => "eu-west",
  },
  {
    id: "actions",
    header: "",
    cellKind: "menu",
    cell: (row) => (
      <RowMenu
        label={`Actions for ${row.name}`}
        items={[
          { label: "Edit", onSelect: () => {} },
          { label: "Pause", onSelect: () => {} },
        ]}
      />
    ),
  },
]

function List() {
  const selection = useRowSelection()
  return (
    <ListTable
      label="Services"
      columns={listColumns}
      rows={ROWS}
      getRowId={(row) => row.id}
      selection={selection}
      bulkActions={() => <BulkButton onClick={() => {}}>Pause</BulkButton>}
      empty="none"
    />
  )
}

const dataColumns: Columns<Row> = [
  {
    accessorKey: "name",
    header: "Name",
    meta: { hideable: false },
    cell: ({ row }) => <NameLine mono>{row.original.name}</NameLine>,
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <StatusBadge look={LOOK(row.original.status)} />,
  },
]

function Data() {
  const selection = useRowSelection()
  return (
    <DataTable
      label="Services"
      columns={dataColumns}
      data={ROWS}
      getRowId={(row) => row.id}
      selection={selection}
      bulkActions={() => <BulkButton onClick={() => {}}>Pause</BulkButton>}
      empty="none"
    />
  )
}

/** Below `sm`: matchMedia says no to `(min-width: 640px)`. */
function asPhone() {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: !query.includes("min-width"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
  )
}

afterEach(() => vi.unstubAllGlobals())

describe("row checkbox names", () => {
  it("names each box after the row's name column when no selectLabel is given", () => {
    const { container } = render(<List />)
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(
      screen.getByRole("checkbox", { name: "Select alert-router" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("checkbox", { name: "Select billing-rollup" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: "Select row" })).toBeNull()
  })

  it("reads a DataTable's cells too (not the component that draws them)", () => {
    const { container } = render(<Data />)
    fireEvent.contextMenu(container.querySelector("tbody tr")!)
    expect(
      screen.getByRole("checkbox", { name: "Select alert-router" })
    ).toBeInTheDocument()
  })

  it("nodeText: a NameLine's name, a StatusBadge's label, no sr-only text", () => {
    expect(
      nodeText(
        <span>
          <NameLine secondary="id">alpha</NameLine>
          <span className="sr-only">hidden</span>
        </span>
      )
    ).toBe("alpha")
    expect(nodeText(<StatusBadge look={LOOK("Failed")} />)).toBe("Failed")
  })
})

describe("phone rows (no mobileRow)", () => {
  it("builds a row from the columns: name, status at the right, the rest muted, the menu last", () => {
    asPhone()
    const { container } = render(<List />)
    expect(container.querySelector("table")).toBeNull()
    const rows = container.querySelectorAll('[data-slot="phone-row"]')
    expect(rows).toHaveLength(2)
    const first = rows[0] as HTMLElement
    // The name truncates on one line (its `wrap` is dropped).
    expect(
      first.querySelector('[data-slot="name-line"] .truncate')
    ).toHaveTextContent("alert-router")
    expect(first).toHaveTextContent("Healthy")
    // A figure carries its head; a priority-3 column stays out.
    expect(first).toHaveTextContent("Health 99%")
    expect(first).not.toHaveTextContent("eu-west")
    expect(
      within(first).getByRole("button", { name: "Actions for alert-router" })
    ).toBeInTheDocument()
  })

  it("puts Select at the end of the phone's Sort row, not in the footer", () => {
    asPhone()
    const { container } = render(<List />)
    const strip = container.querySelector(
      '[data-slot="table-mobile-controls"]'
    )!
    const toggle = within(strip as HTMLElement).getByRole("button", {
      name: "Select",
    })
    expect(
      container.querySelector('[data-slot="table-foot-select"]')
    ).toBeNull()
    fireEvent.click(toggle)
    expect(
      within(strip as HTMLElement).getByRole("button", {
        name: "Exit select mode",
      })
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("checkbox", { name: "Select alert-router" })
    ).toBeInTheDocument()
  })

  it("keeps block-level NameLine secondary cells inline on the metadata line", () => {
    asPhone()
    type Shard = { id: string; part: number; host: string; records: number }
    const shardCols: Columns<Shard> = [
      {
        accessorKey: "part",
        header: "Part",
        meta: { priority: 1, hideable: false },
        cell: ({ row }) => `#${row.original.part}`,
      },
      {
        accessorKey: "host",
        header: "Host",
        meta: { priority: 1, hideable: false },
        cell: ({ row }) => <NameLine mono>{row.original.host}</NameLine>,
      },
      {
        accessorKey: "records",
        header: "Records",
        meta: { align: "end", priority: 2 },
        cell: ({ row }) => String(row.original.records),
      },
    ]
    const { container } = render(
      <DataTable
        label="Shards"
        columns={shardCols}
        data={[{ id: "s1", part: 1, host: "eu-west-node-02", records: 8299 }]}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    const meta = container.querySelector(
      '[data-slot="phone-row"] .text-muted-foreground.whitespace-nowrap'
    )
    expect(meta).not.toBeNull()
    expect(meta).toHaveClass("[&>div]:inline-flex")
    expect(meta).toHaveTextContent("eu-west-node-02 · Records 8299")
  })

  it("truncates .cell-line text children in PhoneRow so tags are never overlapped", () => {
    asPhone()
    const cols: ListColumn<Row>[] = [
      {
        id: "name",
        header: "Name",
        hideable: false,
        cell: (row) => (
          <div className="cell-line">
            <span className="min-w-0 font-medium">{row.name}</span>
            <span data-slot="tag" className="shrink-0">
              ID
            </span>
          </div>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: (row) => <StatusBadge look={LOOK(row.status)} />,
      },
    ]
    const { container } = render(
      <ListTable
        label="Services"
        columns={cols}
        rows={ROWS}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    const cellLine = container.querySelector('[data-slot="phone-row"] .cell-line')
    expect(cellLine).not.toBeNull()
    expect(cellLine?.parentElement).toHaveClass(
      "[&_.cell-line>*:not([data-slot=badge]):not([data-slot=tag]):not([data-slot=row-menu])]:truncate"
    )
  })

  it("marks activeRowId on mobile list items with data-active, primary bar, and no resting fill", () => {
    asPhone()
    const { container } = render(
      <DataTable
        label="Services"
        columns={dataColumns}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowOpen={() => {}}
        activeRowId="b"
        empty="none"
      />
    )
    const items = container.querySelectorAll("ul > li")
    expect(items).toHaveLength(2)
    expect(items[0]).not.toHaveAttribute("data-active")
    expect(items[1]).toHaveAttribute("data-active", "true")
    expect(items[1].className).not.toContain("bg-primary-tint")
    expect(items[1].className).toContain(
      "data-[active=true]:shadow-[inset_2px_0_0_var(--primary-edge)]"
    )
    expect(items[1].className).toContain(
      "has-[[aria-expanded=true]]:bg-table-hover"
    )
    expect(items[1].className).not.toContain("bg-table-selected")
  })

  it("applies option B active row and option 3 row hover across desktop rows and kit.css", () => {
    const { container } = render(
      <ListTable
        label="Services"
        columns={listColumns}
        rows={ROWS}
        getRowId={(r) => r.id}
        onRowOpen={() => {}}
        activeRowId="b"
        empty="none"
      />
    )
    const rows = container.querySelectorAll("tbody tr")
    expect(rows).toHaveLength(2)
    expect(rows[0]).not.toHaveAttribute("data-active")
    expect(rows[1]).toHaveAttribute("data-active", "true")
    expect(rows[1].className).not.toContain("bg-primary-tint")
    expect(rows[1].className).toContain(
      "data-[active=true]:[&>td:first-child]:shadow-[inset_2px_0_0_var(--primary-edge)]"
    )
    expect(rows[1].className).toContain(
      "has-[[aria-expanded=true]]:bg-table-hover"
    )
    expect(rows[1].className).not.toContain("bg-table-selected")

    const css = readFileSync(join(process.cwd(), "app/kit.css"), "utf8")
    expect(css).toContain("background-color: var(--table-hover)")
    // The table footer is bg-subtle now; --table-tint is gone.
    expect(css).not.toContain("--table-tint:")
    expect(css).toContain("--color-table-hover: var(--table-hover);")
    expect(css).toContain("--color-press: var(--press);")
    expect(css).toContain(
      '[data-slot="table-row"][data-active="true"]\n  > :is([data-slot="table-cell"], td):has([data-row-link])'
    )
    expect(css).not.toMatch(/\[data-active="true"\],\s*\[data-unread="true"\]/)
    // Unread rows are not tinted, so their buttons take the normal press step.
    expect(css).not.toContain('[data-unread="true"]:not(')
  })
})

describe("grouped column headers", () => {
  it("drops an all-placeholder group header row when grouped columns are hidden", () => {
    const groupedCols: Columns<Row> = [
      { accessorKey: "name", header: "Service", meta: { hideable: false } },
      {
        id: "metrics",
        header: "Metrics",
        columns: [{ accessorKey: "health", header: "Health" }],
      },
      { accessorKey: "status", header: "Status" },
    ]
    const { container } = render(
      <DataTable
        label="Grouped"
        columns={groupedCols}
        data={ROWS}
        getRowId={(r) => r.id}
        columnsKey="test-grouped-hide"
        defaultHidden={["health"]}
        empty="none"
      />
    )
    expect(container.querySelectorAll("thead tr")).toHaveLength(1)
    expect(
      Array.from(container.querySelectorAll("thead th")).map((th) =>
        th.textContent?.trim()
      )
    ).toEqual(["Service", "Status"])
  })
})

describe("default phone Sort options", () => {
  it("builds asc/desc options from sortable columns and skips unsortable or unnamed ones", () => {
    const options = defaultSortOptions(
      [
        {
          id: "name",
          header: "Name",
          sortable: true,
          sort: "name",
          cell: () => null,
        },
        {
          id: "health",
          header: "Health",
          align: "end",
          sortable: true,
          sort: "health_pct",
          cell: () => null,
        },
        {
          id: "started",
          header: "Started",
          sortable: true,
          sort: "started",
          sortFirst: "desc",
          cell: () => null,
        },
        {
          id: "notes",
          header: "Notes",
          sortable: false,
          cell: () => null,
        },
        {
          id: "actions",
          header: <span className="sr-only">Actions</span>,
          sortable: true,
          sort: "actions",
          cell: () => null,
        },
      ],
      { includeDefault: true }
    )
    expect(options).toEqual([
      { value: "none", label: "Default" },
      { value: "name", label: "Name (A–Z)" },
      { value: "-name", label: "Name (Z–A)" },
      { value: "-health_pct", label: "Health (high)" },
      { value: "health_pct", label: "Health (low)" },
      { value: "-started", label: "Started (desc)" },
      { value: "started", label: "Started (asc)" },
    ])
  })

  it("DataTable without sortOptions renders a phone Sort select from sortable columns and sorts rows", () => {
    asPhone()
    const cols: Columns<Row> = [
      {
        accessorKey: "name",
        header: "Name",
        meta: { hideable: false },
        cell: ({ row }) => <NameLine mono>{row.original.name}</NameLine>,
      },
      {
        accessorKey: "health",
        header: "Health",
        meta: { align: "end" },
        cell: ({ row }) => `${row.original.health}%`,
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: () => null,
      },
    ]
    const { container } = render(
      <DataTable
        label="Services"
        columns={cols}
        data={ROWS}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    const strip = container.querySelector(
      '[data-slot="table-mobile-controls"]'
    ) as HTMLElement
    expect(strip).not.toBeNull()
    const combo = within(strip).getByRole("combobox")
    expect(combo).toHaveTextContent("Default")
    fireEvent.click(combo)
    expect(screen.getByRole("option", { name: "Default" })).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: "Name (A–Z)" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: "Name (Z–A)" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: "Health (high)" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: "Health (low)" })
    ).toBeInTheDocument()

    const nameDesc = screen.getByRole("option", { name: "Name (Z–A)" })
    fireEvent.pointerDown(nameDesc)
    fireEvent.mouseUp(nameDesc)
    fireEvent.click(nameDesc)
    const names = Array.from(
      container.querySelectorAll('[data-slot="phone-row"] [data-slot="name-line"]')
    ).map((el) => el.textContent?.trim())
    expect(names).toEqual(["billing-rollup", "alert-router"])
  })

  it("labels left-aligned numeric columns with (high)/(low) in derived phone Sort options", () => {
    asPhone()
    type Shard = { id: string; partition: number; host: string }
    const cols: Columns<Shard> = [
      {
        accessorKey: "partition",
        header: "Part",
        meta: { hideable: false },
        cell: ({ row }) => `#${row.original.partition}`,
      },
      {
        accessorKey: "host",
        header: "Host",
        cell: ({ row }) => row.original.host,
      },
    ]
    const { container } = render(
      <DataTable
        label="Shards"
        columns={cols}
        data={[
          { id: "s1", partition: 1, host: "node-a" },
          { id: "s2", partition: 2, host: "node-b" },
        ]}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    const strip = container.querySelector(
      '[data-slot="table-mobile-controls"]'
    ) as HTMLElement
    fireEvent.click(within(strip).getByRole("combobox"))
    expect(
      screen.getByRole("option", { name: "Part (high)" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: "Part (low)" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "Part (A–Z)" })).toBeNull()
  })

  it("sorts hex IDs lexicographically when a DataTable column declares sortFn text", () => {
    type Trace = { id: string; traceId: string }
    const cols: Columns<Trace> = [
      {
        accessorKey: "traceId",
        header: "Trace ID",
        sortFn: "text",
        cell: ({ row }) => row.original.traceId,
      },
    ]
    const { container } = render(
      <DataTable
        label="Traces"
        columns={cols}
        data={[
          { id: "1", traceId: "tr_290341" },
          { id: "2", traceId: "tr_92237b" },
          { id: "3", traceId: "tr_a08494" },
          { id: "4", traceId: "tr_a0e161" },
        ]}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    const headerBtn = screen.getByRole("button", { name: /Trace ID/ })
    fireEvent.click(headerBtn)
    const asc = Array.from(container.querySelectorAll("tbody td")).map((td) =>
      td.textContent?.trim()
    )
    expect(asc).toEqual(["tr_290341", "tr_92237b", "tr_a08494", "tr_a0e161"])
    fireEvent.click(headerBtn)
    const desc = Array.from(container.querySelectorAll("tbody td")).map((td) =>
      td.textContent?.trim()
    )
    expect(desc).toEqual(["tr_a0e161", "tr_a08494", "tr_92237b", "tr_290341"])
  })

  it("DataTable with all columns unsortable renders no phone Sort select", () => {
    asPhone()
    const cols: Columns<Row> = [
      {
        accessorKey: "name",
        header: "Name",
        enableSorting: false,
        cell: ({ row }) => row.original.name,
      },
    ]
    const { container } = render(
      <DataTable
        label="Services"
        columns={cols}
        data={ROWS}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    expect(container.querySelector('[data-slot="table-mobile-controls"]')).toBeNull()
  })

  it("ListTable without sortOptions builds phone Sort choices from sortable columns and calls onSortChange", () => {
    asPhone()
    const onSortChange = vi.fn()
    const cols: ListColumn<Row>[] = [
      {
        id: "name",
        header: "Name",
        hideable: false,
        sort: "service_name",
        cell: (row) => row.name,
      },
      {
        id: "health",
        header: "Health",
        align: "end",
        sort: "health",
        sortFirst: "desc",
        cell: (row) => `${row.health}%`,
      },
      {
        id: "status",
        header: "Status",
        cell: (row) => row.status,
      },
    ]
    const { container } = render(
      <ListTable
        label="Services"
        columns={cols}
        rows={ROWS}
        getRowId={(r) => r.id}
        sort="-health"
        onSortChange={onSortChange}
        empty="none"
      />
    )
    const strip = container.querySelector(
      '[data-slot="table-mobile-controls"]'
    ) as HTMLElement
    const combo = within(strip).getByRole("combobox")
    expect(combo).toHaveTextContent("Health (high)")
    fireEvent.click(combo)
    expect(screen.getByRole("option", { name: "Default" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /Status/ })).toBeNull()
    const opt = screen.getByRole("option", { name: "Name (Z–A)" })
    fireEvent.pointerDown(opt)
    fireEvent.mouseUp(opt)
    fireEvent.click(opt)
    expect(onSortChange).toHaveBeenCalledWith("-service_name")
  })

  it("preserves explicit sortOptions untouched and hides Sort when sortOptions is empty", () => {
    asPhone()
    const custom = [{ value: "-name", label: "Custom Z to A" }]
    const { container, rerender } = render(
      <DataTable
        label="Services"
        columns={dataColumns}
        data={ROWS}
        getRowId={(r) => r.id}
        sortOptions={custom}
        empty="none"
      />
    )
    const combo = within(
      container.querySelector('[data-slot="table-mobile-controls"]') as HTMLElement
    ).getByRole("combobox")
    fireEvent.click(combo)
    expect(
      screen.getByRole("option", { name: "Custom Z to A" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "Name (A–Z)" })).toBeNull()

    rerender(
      <DataTable
        label="Services"
        columns={dataColumns}
        data={ROWS}
        getRowId={(r) => r.id}
        sortOptions={[]}
        empty="none"
      />
    )
    expect(
      container.querySelector('[data-slot="table-mobile-controls"]')
    ).toBeNull()
  })

  it("renders no mobile Sort controls on desktop", () => {
    const { container } = render(
      <DataTable
        label="Services"
        columns={dataColumns}
        data={ROWS}
        getRowId={(r) => r.id}
        empty="none"
      />
    )
    expect(
      container.querySelector('[data-slot="table-mobile-controls"]')
    ).toBeNull()
  })
})
