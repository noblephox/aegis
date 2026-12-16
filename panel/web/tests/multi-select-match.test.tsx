import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { FilterField, FilterSheetContext } from "@/components/kit/filter-bar"
import { MultiSelect } from "@/components/kit/multi-select"
import { defineStatuses, statusOptions } from "@/components/kit/status-badge"
function Tags({ start }: { start: string[] }) {
  const [value, setValue] = useState(start)
  return (
    <FilterField id="tags" label="Tags" active={value.length > 0}>
      <MultiSelect
        id="tags"
        labelledBy="tags-label"
        value={value}
        onChange={setValue}
        options={["canary", "audited", "nightly"].map((tag) => ({
          value: tag,
          label: tag,
          count: 2,
        }))}
      />
    </FilterField>
  )
}
const pill = () => document.getElementById("tags")!

describe("MultiSelect: picks mean any of them", () => {
  it("has no Any / All switch: a plain list of checkboxes", () => {
    render(<Tags start={["canary"]} />)
    fireEvent.click(pill())
    expect(screen.queryByRole("radiogroup")).toBeNull()
    expect(screen.queryByRole("radio")).toBeNull()
    expect(screen.getByRole("listbox")).toHaveAttribute(
      "aria-multiselectable",
      "true"
    )
    const options = screen.getAllByRole("option")
    expect(options).toHaveLength(3)
    for (const option of options)
      expect(option.querySelector('[data-slot="option-checkbox"]')).not.toBeNull()
    // Up from the first option stays in the list (no switch above it).
    options[0].focus()
    fireEvent.keyDown(options[0], { key: "ArrowUp" })
    expect(document.activeElement).toBe(options[0])
  })

  it("the pill reads the first pick and +N more", () => {
    const { unmount } = render(<Tags start={["canary", "audited"]} />)
    expect(pill()).toHaveTextContent("canary+1")
    expect(pill()).toHaveAccessibleName("Tags: canary +1")
    unmount()
    render(<Tags start={["canary", "audited", "nightly"]} />)
    expect(pill()).toHaveTextContent("canary+2")
    expect(pill()).not.toHaveTextContent("&")
  })

  it("stays open for multiple picks inside the phone Filters sheet", () => {
    render(
      <FilterSheetContext value={true}>
        <Tags start={[]} />
      </FilterSheetContext>
    )
    fireEvent.click(pill())
    fireEvent.click(screen.getByRole("option", { name: /canary/ }))
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("option", { name: /audited/ }))
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("option", { name: /nightly/ }))
    expect(screen.getByRole("listbox")).toBeInTheDocument()
    expect(pill()).toHaveTextContent("canary+2")
  })
})

describe("statusOptions", () => {
  it("draws each state with its badge's icon, and counts a missing one as 0", () => {
    const map = defineStatuses({
      up: { tone: "ok", label: "Up" },
      down: { tone: "danger", label: "Down" },
    })
    const options = statusOptions(map, ["down", "up"], { down: 3 })
    expect(options.map((o) => [o.value, o.text, o.count])).toEqual([
      ["down", "Down", 3],
      ["up", "Up", 0],
    ])
    const { container } = render(<>{options[0].label}</>)
    expect(container.querySelector("svg.text-danger-icon")).not.toBeNull()
    expect(container).toHaveTextContent("Down")
  })
})
