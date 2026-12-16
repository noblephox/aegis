import { act, render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { ChartContainer, ChartTooltipContent } from "@/components/ui/chart"

describe("ChartTooltipContent positioning guard", () => {
  it("renders measurable pending DOM on first active frame, then opens and resets cleanly", () => {
    vi.useFakeTimers()
    try {
      const payload = [
        {
          dataKey: "requests",
          name: "requests",
          value: 1200,
          color: "var(--chart-value)",
          graphicalItemId: "line-requests",
        },
      ]
      const { container, rerender } = render(
        <ChartContainer config={{ requests: { label: "Requests" } }}>
          <ChartTooltipContent active payload={payload} label="05:00" />
        </ChartContainer>
      )
      // Immediately measurable (non-null) so Recharts computes translate(...) on commit 1,
      // while hidden via data-state="pending" until the hover-intent delay elapses.
      const tooltip = container.querySelector('[data-slot="chart-tooltip"]')
      expect(tooltip).not.toBeNull()
      expect(tooltip).toHaveAttribute("data-state", "pending")
      expect(tooltip).toHaveClass("invisible")

      act(() => {
        vi.advanceTimersByTime(160)
      })
      expect(tooltip).toHaveAttribute("data-state", "open")
      expect(tooltip).not.toHaveClass("invisible")

      // Deactivating unmounts content and resets state synchronously for the next entry.
      rerender(
        <ChartContainer config={{ requests: { label: "Requests" } }}>
          <ChartTooltipContent active={false} payload={[]} label="05:00" />
        </ChartContainer>
      )
      expect(container.querySelector('[data-slot="chart-tooltip"]')).toBeNull()

      rerender(
        <ChartContainer config={{ requests: { label: "Requests" } }}>
          <ChartTooltipContent active payload={payload} label="06:00" />
        </ChartContainer>
      )
      expect(
        container.querySelector('[data-slot="chart-tooltip"]')
      ).toHaveAttribute("data-state", "pending")
    } finally {
      vi.useRealTimers()
    }
  })

  it("formats values via valueFormatter and falls back cleanly when formatter returns undefined", () => {
    const payload = [
      {
        dataKey: "requests",
        name: "requests",
        value: 2002,
        color: "var(--chart-value)",
        graphicalItemId: "line-requests",
      },
    ]
    const { container } = render(
      <ChartContainer config={{ requests: { label: "Requests" } }}>
        <ChartTooltipContent
          active
          payload={payload}
          label="05:00"
          formatter={() => undefined}
          valueFormatter={(v) => `$${String(v)}`}
        />
      </ChartContainer>
    )
    expect(
      container.querySelector('[data-slot="chart-tooltip-value"]')
    ).toHaveTextContent("$2002")
  })
})
