import { fireEvent, render, screen } from "@testing-library/react"
import { Trash2Icon, PencilIcon } from "lucide-react"
import { describe, expect, it, vi } from "vitest"

import { RowMenu } from "@/components/kit/row-menu"
import { TooltipProvider } from "@/components/ui/tooltip"

const wrap = (ui: React.ReactNode) =>
  render(<TooltipProvider>{ui}</TooltipProvider>)

describe("RowMenu with one item is that action as a button", () => {
  it("in a page header: a labelled button, no menu", () => {
    const onSelect = vi.fn()
    wrap(
      <RowMenu
        label="More actions for catalog-sync"
        size="icon"
        variant="outline"
        items={[
          {
            label: "Delete item",
            icon: Trash2Icon,
            onSelect,
            destructive: "dialog",
          },
        ]}
      />
    )
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Delete item" }))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it("in a row: an icon button named by the item", () => {
    wrap(
      <RowMenu
        label="Actions for invoice 2041"
        items={[
          { label: "Edit invoice 2041", icon: PencilIcon, onSelect: () => {} },
        ]}
      />
    )
    expect(
      screen.getByRole("button", { name: "Edit invoice 2041" })
    ).toBeInTheDocument()
  })

  it("a heading or a controlled open keeps the menu", () => {
    wrap(
      <RowMenu
        label="Actions for x"
        open={false}
        onOpenChange={() => {}}
        items={[{ label: "Delete", onSelect: () => {}, destructive: "dialog" }]}
      />
    )
    expect(
      screen.getByRole("button", { name: "Actions for x" })
    ).toBeInTheDocument()
  })
})

describe("RowMenu separators", () => {
  it("draws no line above the destructive group when nothing is above it", async () => {
    wrap(
      <RowMenu
        label="Actions for x"
        items={[
          { label: "Delete", onSelect: () => {}, destructive: "dialog" },
          { label: "Reset", onSelect: () => {}, destructive: "dialog" },
        ]}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "Actions for x" }))
    await screen.findByRole("menu")
    expect(
      document.querySelectorAll('[data-slot="dropdown-menu-separator"]')
    ).toHaveLength(0)
  })
})
