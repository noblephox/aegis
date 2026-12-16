import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { NameLine } from "@/components/kit/name-line"
import { Tag } from "@/components/kit/tag"

/**
 * jsdom has no layout, so these pin the two things layout depends on: which
 * element is allowed to shrink, and by how much more than the name. The real
 * widths are checked by e2e/cell-geometry.spec.ts.
 */
describe("NameLine", () => {
  it("drops the secondary text whole before the name truncates", () => {
    render(<NameLine secondary="run-0239">checkout_core</NameLine>)
    const name = screen.getByText("checkout_core")
    const secondary = screen.getByText("run-0239")
    expect(name).toHaveClass("min-w-0", "truncate")
    // The pair sits in a one-line box that wraps and clips: the id leaves
    // whole. It is never truncated itself.
    expect(secondary).not.toHaveClass("truncate")
    expect(secondary).toHaveClass("whitespace-nowrap")
    expect(secondary.parentElement).toHaveClass(
      "flex-wrap",
      "overflow-hidden",
      "h-6"
    )
    expect(name.parentElement).toBe(secondary.parentElement)
  })

  it("renders no secondary element when there is none", () => {
    const { container } = render(<NameLine>checkout_core</NameLine>)
    expect(
      container.querySelectorAll("[data-slot='name-line'] > span")
    ).toHaveLength(1)
  })

  it("wraps the name instead of truncating it when asked", () => {
    render(<NameLine wrap>checkout_core</NameLine>)
    expect(screen.getByText("checkout_core")).not.toHaveClass("truncate")
  })
})

describe("Tag", () => {
  it("can be narrowed by its parent and truncates its text, not its icon", () => {
    render(
      <Tag>
        <svg data-testid="icon" />
        Record volume drop
      </Tag>
    )
    const text = screen.getByText("Record volume drop")
    const tag = text.closest("[data-slot='tag']")
    expect(tag).toHaveClass("min-w-0", "max-w-full")
    expect(text).toHaveClass("truncate")
    expect(screen.getByTestId("icon").parentElement).toBe(tag)
  })
})
