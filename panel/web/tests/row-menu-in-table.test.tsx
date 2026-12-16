import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { describe, expect, it } from "vitest"

import { BulkButton } from "@/components/kit/bulk-bar"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import { RowMenu, rowMenuOpeners } from "@/components/kit/row-menu"
import { useRowSelection } from "@/hooks/use-row-selection"

/**
 * A row's menu inside the two tables, with the open row kept in the screen's
 * state (so the columns are rebuilt each time a menu opens, the usual way a
 * screen writes it).
 */
type Row = { id: string }
const ROWS: Row[] = [{ id: "alpha" }, { id: "beta" }]

function useRowMenu() {
  const [openId, setOpenId] = useState<string | null>(null)
  const set = (id: string) => (open: boolean) => setOpenId(open ? id : null)
  return {
    menu: ({ id }: Row) => (
      <RowMenu
        label={`Actions for ${id}`}
        open={openId === id}
        onOpenChange={set(id)}
        items={[
          { label: "Edit", onSelect: () => {} },
          { label: "Delete", destructive: "dialog", onSelect: () => {} },
        ]}
      />
    ),
    rowEvents: ({ id }: Row) => rowMenuOpeners(set(id)),
  }
}

const shared = {
  label: "Rows",
  getRowId: (row: Row) => row.id,
  selectLabel: (row: Row) => `Select ${row.id}`,
  bulkActions: () => <BulkButton onClick={() => {}}>Pause</BulkButton>,
  empty: "none",
}

function Data({ selectable = true }: { selectable?: boolean }) {
  const selection = useRowSelection()
  const { menu, rowEvents } = useRowMenu()
  const columns: Columns<Row> = [
    { accessorKey: "id", header: "Name" },
    {
      id: "actions",
      header: "",
      meta: { cellKind: "menu" },
      cell: ({ row }) => menu(row.original),
    },
  ]
  return (
    <DataTable
      {...shared}
      columns={columns}
      data={ROWS}
      rowEvents={rowEvents}
      selection={selectable ? selection : undefined}
    />
  )
}

function List({ selectable = true }: { selectable?: boolean }) {
  const selection = useRowSelection()
  const { menu, rowEvents } = useRowMenu()
  const columns: ListColumn<Row>[] = [
    { id: "name", header: "Name", cell: (row) => row.id },
    { id: "actions", header: "", cellKind: "menu", cell: menu },
  ]
  return (
    <ListTable
      {...shared}
      columns={columns}
      rows={ROWS}
      rowEvents={rowEvents}
      selection={selectable ? selection : undefined}
    />
  )
}

describe.each([
  ["DataTable", Data],
  ["ListTable", List],
])("a row menu in a %s", (_, Table) => {
  it("keeps its button, and hands the focus back to it on Escape", async () => {
    render(<Table />)
    const button = screen.getByRole("button", { name: "Actions for alpha" })
    button.focus()
    fireEvent.click(button)
    const menu = await screen.findByRole("menu")
    expect(button).toBeInTheDocument()
    fireEvent.keyDown(menu, { key: "Escape" })
    await waitFor(() => expect(button).toHaveFocus())
  })

  it("hands the focus to its button after a right-click on the row", async () => {
    render(<Table />)
    fireEvent.contextMenu(screen.getByText("beta"))
    fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" })
    const button = screen.getByRole("button", { name: "Actions for beta" })
    await waitFor(() => expect(button).toHaveFocus())
  })

  it("has Select, which enters Select Mode with that row ticked", async () => {
    render(<Table />)
    fireEvent.contextMenu(screen.getByText("beta"))
    const items = await screen.findAllByRole("menuitem")
    expect(items.map((item) => item.textContent)).toEqual([
      "Edit",
      "Select",
      "Delete",
    ])
    fireEvent.click(screen.getByRole("menuitem", { name: "Select" }))
    const box = await screen.findByRole("checkbox", { name: "Select beta" })
    expect(box).toHaveAttribute("aria-checked", "true")
    expect(
      screen.getByRole("checkbox", { name: "Select alpha" })
    ).toHaveAttribute("aria-checked", "false")
    await waitFor(() => expect(box).toHaveFocus())
  })

  it("has no Select where rows can't be selected", async () => {
    render(<Table selectable={false} />)
    fireEvent.contextMenu(screen.getByText("beta"))
    expect(await screen.findAllByRole("menuitem")).toHaveLength(2)
  })
})
