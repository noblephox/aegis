import { render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean | null
  }) => {
    void _prefetch
    // eslint-disable-next-line no-restricted-syntax -- the stand-in for next/link itself
    return <a href={href} {...rest} />
  },
}))

import { DataTable, type Columns } from "@/components/kit/data-table"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import {
  StatusBadge,
  defineStatuses,
  statusOf,
} from "@/components/kit/status-badge"
import type { ColumnLayout } from "@/components/kit/table-columns"

type Row = { id: string; name: string; state: string; cpu: number }

const STATES = defineStatuses({
  Active: { tone: "ok", label: "Active" },
  Degraded: { tone: "warn", label: "Degraded" },
})

const ROWS: Row[] = [
  { id: "a", name: "alpha-router", state: "Active", cpu: 12 },
  {
    id: "b",
    name: "beta-dispatcher-with-a-long-name",
    state: "Degraded",
    cpu: 87,
  },
]

// One layout per column, written once and given to both tables. Cells are
// elements: a DataTable cell function that returns a bare string is drawn
// through its own component, so its <td> is not marked data-cell="text" as a
// ListTable's is (and misses the text-box trim in kit.css). Known, kept.
const LAYOUT: Record<string, ColumnLayout> = {
  name: { hideable: false, priority: 1, minWidth: 140, wrap: "truncate" },
  state: { width: "fit", priority: 1 },
  cpu: { align: "end", width: "w-20", priority: 2 },
}

const listColumns: ListColumn<Row>[] = [
  {
    id: "name",
    header: "Name",
    ...LAYOUT.name,
    cell: (row) => <span>{row.name}</span>,
  },
  {
    id: "state",
    header: "State",
    ...LAYOUT.state,
    cell: (row) => <StatusBadge look={statusOf(STATES, row.state)} />,
  },
  {
    id: "cpu",
    header: "CPU",
    ...LAYOUT.cpu,
    cell: (row) => <span>{row.cpu}%</span>,
  },
]

const dataColumns: Columns<Row> = [
  {
    accessorKey: "name",
    header: "Name",
    enableSorting: false,
    meta: LAYOUT.name,
    cell: ({ row }) => <span>{row.original.name}</span>,
  },
  {
    accessorKey: "state",
    header: "State",
    enableSorting: false,
    meta: LAYOUT.state,
    cell: ({ row }) => (
      <StatusBadge look={statusOf(STATES, row.original.state)} />
    ),
  },
  {
    accessorKey: "cpu",
    header: "CPU",
    enableSorting: false,
    meta: LAYOUT.cpu,
    cell: ({ row }) => <span>{row.original.cpu}%</span>,
  },
]

/** The table and its width rules, with React's generated ids made equal. */
function drawn(container: HTMLElement) {
  const surface = container.querySelector(".surface")!
  return surface.innerHTML.replace(/_r_[0-9a-z]+_|«[^»]+»|:r[0-9a-z]+:/g, "ID")
}

describe("ListTable and DataTable draw the same column the same way", () => {
  it("heads, cells, widths and row links match", () => {
    const shared = {
      label: "Services",
      empty: "Nothing",
      rowHref: (row: Row) => `/services/${row.id}`,
      rowLabel: (row: Row) => `Open ${row.name}`,
      activeRowId: null,
    }
    const list = render(
      <ListTable
        {...shared}
        columns={listColumns}
        rows={ROWS}
        getRowId={(row) => row.id}
      />
    )
    const data = render(
      <DataTable
        {...shared}
        columns={dataColumns}
        data={ROWS}
        getRowId={(row) => row.id}
        showTotal={false}
      />
    )
    expect(drawn(data.container)).toBe(drawn(list.container))
    expect(list.container.querySelectorAll("tbody .row-host")).toHaveLength(2)
  })
})
