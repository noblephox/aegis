import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import {
  defineStatuses,
  StatusBadge,
  statusOf,
  UNKNOWN_STATUS,
} from "@/components/kit/status-badge"

describe("StatusBadge", () => {
  it("renders the label and a spinning icon when busy", () => {
    const { container } = render(
      <StatusBadge look={{ tone: "info", label: "running", busy: true }} />
    )
    expect(screen.getByText("running")).toBeTruthy()
    expect(container.querySelector(".animate-spin")).not.toBeNull()
  })

  it("reads the title instead of a bare count", () => {
    render(
      <StatusBadge look={UNKNOWN_STATUS} title="3 unknown">
        3
      </StatusBadge>
    )
    // The visible "3" is hidden from screen readers; the title is read.
    expect(screen.getByText("3").getAttribute("aria-hidden")).toBe("true")
    expect(screen.getByText("3 unknown").className).toContain("sr-only")
  })
})

describe("statusOf", () => {
  const RUN = defineStatuses({ complete: { tone: "ok", label: "complete" } })

  it("falls back to unknown for states the map doesn't know", () => {
    expect(statusOf(RUN, "complete").label).toBe("complete")
    expect(statusOf(RUN, "exploded")).toBe(UNKNOWN_STATUS)
    expect(statusOf(RUN, "constructor")).toBe(UNKNOWN_STATUS)
    expect(statusOf(RUN, null)).toBe(UNKNOWN_STATUS)
  })
})
