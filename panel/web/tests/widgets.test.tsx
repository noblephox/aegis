import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { fireEvent, render, screen } from "@testing-library/react"
import { HomeIcon } from "lucide-react"
import { describe, expect, it } from "vitest"

import {
  CHART_TONE,
  chartColor,
  ChartKey,
} from "@/components/widgets/chart-card"
import { Countdown } from "@/components/widgets/countdown"
import { Delta } from "@/components/widgets/delta"
import { ItemList } from "@/components/widgets/item-list"
import { KpiStrip, KpiStripItem } from "@/components/widgets/kpi-strip"
import {
  LiveDot,
  PulseBars,
  TickerNumber,
  Waveform,
} from "@/components/widgets/live"
import { QuoteCarousel } from "@/components/widgets/quote-carousel"
import { RankedList } from "@/components/widgets/ranked-list"

describe("widgets", () => {
  it("a Delta is good or bad by direction and by what is good for the figure", () => {
    const { container } = render(
      <>
        <Delta value={5} text="+5%" />
        <Delta value={-5} text="-5%" />
        <Delta value={-5} text="-5 ms" goodWhen="down" />
        <Delta value={0} text="0%" />
      </>
    )
    const marks = Array.from(
      container.querySelectorAll("[data-slot=delta]"),
      (el) => el.getAttribute("data-good")
    )
    expect(marks).toEqual(["true", "false", "true", null])
    // The direction is said in words, not by colour alone.
    expect(screen.getAllByText("Down:", { exact: false }).length).toBe(2)
  })

  it("a KPI strip cell prints the figure, its change and what it is against", () => {
    render(
      <KpiStrip>
        <KpiStripItem
          label="Sessions"
          value="248.6k"
          delta={{ value: 2.1, text: "2.1%" }}
          from="243.5k"
          period="last 4 weeks"
        />
      </KpiStrip>
    )
    expect(screen.getByText("Sessions")).toBeInTheDocument()
    expect(screen.getByText("248.6k")).toBeInTheDocument()
    expect(screen.getByText(/243.5k · last 4 weeks/)).toBeInTheDocument()
  })

  it("a chart key lists each part with its figure and share", () => {
    render(
      <ChartKey
        items={[
          {
            key: "a",
            label: "Checking",
            color: chartColor(0),
            value: "$53.9K",
            share: "42%",
          },
          {
            key: "b",
            label: "Savings",
            color: chartColor(1),
            value: "$39.8K",
          },
        ]}
      />
    )
    expect(screen.getByText("Checking")).toBeInTheDocument()
    expect(screen.getByText("$53.9K")).toBeInTheDocument()
    expect(screen.getByText("42%")).toBeInTheDocument()
    // The categorical palette: the accent first, then the others, then grey.
    expect(chartColor(0)).toBe("var(--chart-1)")
    expect(chartColor(1)).toBe("var(--chart-2)")
    expect(chartColor(5)).toBe("var(--chart-6)")
    expect(chartColor(6)).toBe("var(--chart-1)")
  })

  it("a chart uses one soft status palette in the StatusBadge hues", () => {
    expect(CHART_TONE.ok).toBe("var(--chart-ok)")
    expect(CHART_TONE.info).toBe("var(--chart-info)")
    expect(CHART_TONE.warn).toBe("var(--chart-warn)")
    expect(CHART_TONE.danger).toBe("var(--chart-danger)")
  })

  it("every chart widget hides the picture and says it in words", () => {
    const dir = join(__dirname, "..", "components", "widgets")
    const charts = readdirSync(dir).filter((name) => /-chart\.tsx$/.test(name))
    expect(charts.length).toBeGreaterThanOrEqual(3)
    for (const name of charts) {
      const source = readFileSync(join(dir, name), "utf8")
      expect(source, name).toMatch(
        /<figcaption className="sr-only">\s*\{(summary|caption)\}/
      )
      // The words carry the figures, built from the data (lib/chart-caption).
      expect(source, name).toMatch(/\b(seriesCaption|partsCaption)\(/)
      expect(source, name).toMatch(/accessibilityLayer=\{false\}/)
      expect(source, name).toMatch(/useReducedMotion\(\)/)
    }
  })

  it("a ranked list is a table to assistive tech, with its columns named", () => {
    render(
      <RankedList
        label="Products"
        columns={["Share", "Sales"]}
        rows={[
          {
            key: "1",
            name: "Linen overshirt",
            detail: "Apparel",
            values: ["18%", "$8,740"],
          },
        ]}
      />
    )
    const table = screen.getByRole("table", { name: "Products" })
    expect(table).toBeInTheDocument()
    const headerRow = table.querySelector<HTMLElement>('[role="row"]')!
    expect(headerRow.className).toContain("border-b")
    expect(headerRow.className).not.toContain("bg-table-tint")
    expect(headerRow.className).not.toContain("border-y")
    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent)
    ).toEqual(["Products", "Share", "Sales"])
    expect(screen.getByText("$8,740")).toBeInTheDocument()
  })

  it("an item with an off-site href is a plain row, not a link", () => {
    render(
      <ItemList
        label="Bills"
        items={[
          { key: "a", icon: HomeIcon, title: "Lease", href: "/bills/1" },
          {
            key: "b",
            icon: HomeIcon,
            title: "Phish",
            href: "https://evil.example",
          },
        ]}
      />
    )
    expect(
      screen.getAllByRole("link").map((a) => a.getAttribute("href"))
    ).toEqual(["/bills/1"])
  })

  it("the quote carousel steps through and wraps around", async () => {
    render(
      <QuoteCarousel
        label="Reviews"
        quotes={[
          { key: "1", author: "Ann", text: "One", rating: 5 },
          { key: "2", author: "Bo", text: "Two" },
        ]}
      />
    )
    expect(screen.getByText("Ann")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByText("Bo")).toBeInTheDocument()
    expect(screen.getByText("2 of 2")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByText("Ann")).toBeInTheDocument()
  })

  it("live widgets say their state in words and hide the moving parts", () => {
    const { container } = render(
      <>
        <LiveDot />
        <LiveDot paused />
        <TickerNumber value={1234} />
        <PulseBars values={[0, 5, 10]} summary="Three readings" />
        <Waveform values={[1, 2, 3]} summary="A signal" />
      </>
    )
    expect(screen.getByText("Live")).toBeInTheDocument()
    expect(screen.getByText("Paused")).toBeInTheDocument()
    // The settled figure for assistive tech; the stepping one is hidden.
    expect(
      container.querySelector("[data-slot=ticker-number] .sr-only")
    ).toHaveTextContent("1,234")
    expect(
      screen.getByRole("img", { name: "Three readings" })
    ).toBeInTheDocument()
    expect(screen.getByRole("img", { name: "A signal" })).toBeInTheDocument()
  })

  it("the countdown starts, and reports that it is running", () => {
    const seen: boolean[] = []
    render(
      <Countdown
        label="Window"
        seconds={90}
        onRunningChange={(on) => seen.push(on)}
      />
    )
    expect(screen.getByRole("timer", { name: "Window" })).toHaveTextContent(
      "01:30"
    )
    fireEvent.click(screen.getByRole("button", { name: "Start" }))
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument()
    expect(seen).toEqual([false, true])
  })

  it("the folder carries its MIT notice, and no widget brings its own table, filter or shell", () => {
    const dir = join(__dirname, "..", "components", "widgets")
    expect(readFileSync(join(dir, "NOTICE.md"), "utf8")).toMatch(
      /MIT License[\s\S]*Mohammed Arham Khan/
    )
    const own = readdirSync(dir)
      .filter((name) => name.endsWith(".tsx"))
      .filter((name) =>
        /components\/ui\/(table|sidebar)|<table\b/.test(
          readFileSync(join(dir, name), "utf8")
        )
      )
    expect(own).toEqual([])
  })
})
