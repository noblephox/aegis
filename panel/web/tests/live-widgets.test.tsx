import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { PulseBars } from "@/components/widgets/live"

const bars = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-slot=pulse-bar]"))

describe("PulseBars", () => {
  it("moves the same bars one place along when a reading arrives", () => {
    const { container, rerender } = render(
      <PulseBars values={[1, 5, 3, 2]} summary="Readings" />
    )
    const before = bars(container)
    rerender(<PulseBars values={[5, 3, 2, 4]} summary="Readings" />)
    const after = bars(container)
    expect(after).toHaveLength(4)
    // The same elements, not only equal ones.
    after.slice(0, 3).forEach((bar, i) => expect(bar).toBe(before[i + 1]))
    expect(before).not.toContain(after[3])
  })

  it("grows the newest bar in place while its reading is being taken", () => {
    const { container, rerender } = render(
      <PulseBars values={[1, 5, 3, 2]} summary="Readings" />
    )
    const before = bars(container)
    rerender(<PulseBars values={[1, 5, 3, 3]} summary="Readings" />)
    bars(container).forEach((bar, i) => expect(bar).toBe(before[i]))
  })
})
