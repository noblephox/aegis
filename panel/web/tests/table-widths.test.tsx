import { render } from "@testing-library/react"
import { useState } from "react"
import { act } from "react"
import { describe, expect, it, vi } from "vitest"

const PARAMS = new URLSearchParams()
const ROUTER = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }
vi.mock("next/navigation", () => ({
  useRouter: () => ROUTER,
  usePathname: () => "/",
  useSearchParams: () => PARAMS,
}))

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

import { contentWidth } from "@/components/kit/cell-width"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { RowMenu } from "@/components/kit/row-menu"

type Row = { id: string; name: string }

const ROWS: Row[] = Array.from({ length: 150 }, (_, i) => ({
  id: `r${i}`,
  name: `row-${i}`,
}))

describe("table cell widths", () => {
  it("are not re-measured when only the parent re-renders (a live tick)", () => {
    const cell = vi.fn((row: Row) => <span>{row.name}</span>)
    const columns: Columns<Row> = [
      {
        id: "name",
        header: "Name",
        accessorKey: "name",
        cell: ({ row }) => cell(row.original),
        meta: { wrap: "truncate", priority: 1 },
      },
    ]
    let tick: () => void = () => {}
    function Screen() {
      const [n, setN] = useState(0)
      tick = () => setN((at) => at + 1)
      return (
        <>
          <span>{n}</span>
          <DataTable<Row>
            columns={columns}
            data={ROWS}
            getRowId={(row) => row.id}
            pageSize={10}
            urlState
            filterKey="x"
            onRowOpen={() => {}}
            activeRowId="r1"
            columnsKey="t-widths"
            steady
            empty="No rows."
          />
        </>
      )
    }
    render(<Screen />)
    // Every row is measured once (150), and the page's 10 drawn.
    expect(cell.mock.calls.length).toBeGreaterThanOrEqual(150)
    const before = cell.mock.calls.length
    act(() => tick())
    act(() => tick())
    // A re-render draws the page again at most; it never re-measures 150 rows.
    expect(cell.mock.calls.length - before).toBeLessThan(60)
  })

  it("measures RowMenu as its 28px trigger so width:'fit' columns never clip it (FIX-054)", () => {
    expect(
      contentWidth(
        <RowMenu
          label="Row actions"
          items={[{ label: "Edit", onSelect: () => {} }]}
        />
      )
    ).toBe(28)
  })
})
