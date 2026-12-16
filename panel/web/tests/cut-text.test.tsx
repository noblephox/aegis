import { fireEvent, render, screen } from "@testing-library/react"
import { LayersIcon } from "lucide-react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CutText, cutTextTitles } from "@/components/kit/cut-text"
import { EntityChip } from "@/components/kit/entity-chip"

/** jsdom has no layout: say how wide the text is and how much room it has. */
function layout(el: HTMLElement, text: number, room: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: text })
  Object.defineProperty(el, "clientWidth", { configurable: true, value: room })
}

describe("CutText", () => {
  afterEach(() => document.body.replaceChildren())

  it("has no tooltip while its text is readable in full", () => {
    render(<CutText>Data pipeline</CutText>)
    const el = screen.getByText("Data pipeline")
    layout(el, 80, 120)
    fireEvent.pointerEnter(el)
    expect(el).not.toHaveAttribute("title")
  })

  it("shows the full text as a tooltip while it is cut off, and drops it when it fits again", () => {
    render(<CutText>Global Edge Gateways</CutText>)
    const el = screen.getByText("Global Edge Gateways")
    layout(el, 140, 90)
    fireEvent.pointerEnter(el)
    expect(el).toHaveAttribute("title", "Global Edge Gateways")
    layout(el, 140, 160)
    fireEvent.pointerEnter(el)
    expect(el).not.toHaveAttribute("title")
  })

  it("renders as a block-level min-w-0 truncating box so it clips inside table cells", () => {
    render(
      <table>
        <tbody>
          <tr>
            <td>
              <CutText className="font-mono">very_long_expression == true</CutText>
            </td>
          </tr>
        </tbody>
      </table>
    )
    const el = screen.getByText("very_long_expression == true")
    expect(el.className).toContain("block")
    expect(el.className).toContain("min-w-0")
    expect(el.className).toContain("truncate")
  })
})

describe("EntityChip tooltip", () => {
  it("never repeats a name that fits", () => {
    render(
      <EntityChip icon={LayersIcon} href="/groups/1">
        Data pipeline
      </EntityChip>
    )
    const chip = screen.getByRole("link")
    const name = screen.getByText("Data pipeline")
    layout(name, 80, 120)
    fireEvent.pointerEnter(name)
    expect(chip).not.toHaveAttribute("title")
    expect(name).not.toHaveAttribute("title")
  })

  it("names a cut-off chip in full, with its count", () => {
    render(
      <EntityChip icon={LayersIcon} href="/groups/1" trailing="12">
        Global Edge Gateways
      </EntityChip>
    )
    const name = screen.getByText("Global Edge Gateways")
    layout(name, 140, 60)
    fireEvent.pointerEnter(name)
    expect(name).toHaveAttribute("title", "Global Edge Gateways 12")
  })

  it("keeps a tooltip the caller wrote", () => {
    render(
      <EntityChip icon={LayersIcon} href="/groups/1" title="Owned by Payments">
        Data pipeline
      </EntityChip>
    )
    expect(screen.getByRole("link")).toHaveAttribute(
      "title",
      "Owned by Payments"
    )
  })
})

describe("cutTextTitles vertical line-clamp", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  function mountClampedRow(opts: {
    text: string
    clientHeight: number
    scrollHeight: number
    lineHeight: string
    webkitLineClamp: string
  }) {
    render(
      <table>
        <tbody {...cutTextTitles}>
          <tr>
            <td>
              <div data-cell-wrap="clamp-2">
                <div className="cell-line">
                  <span style={{ overflow: "hidden" }}>{opts.text}</span>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    )
    const span = screen.getByText(opts.text)
    const td = span.closest("td")!
    Object.defineProperty(span, "clientHeight", {
      configurable: true,
      value: opts.clientHeight,
    })
    Object.defineProperty(span, "scrollHeight", {
      configurable: true,
      value: opts.scrollHeight,
    })
    Object.defineProperty(span, "clientWidth", {
      configurable: true,
      value: 200,
    })
    Object.defineProperty(span, "scrollWidth", {
      configurable: true,
      value: 200,
    })
    const origGetComputedStyle = window.getComputedStyle
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      const style = origGetComputedStyle(el)
      if (el === span) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "webkitLineClamp") return opts.webkitLineClamp
            if (prop === "lineHeight") return opts.lineHeight
            if (prop === "overflowX") return "hidden"
            const val = Reflect.get(target, prop)
            return typeof val === "function" ? val.bind(target) : val
          },
        })
      }
      return style
    })
    document.elementsFromPoint = vi.fn(() => [span, td])
    fireEvent.pointerMove(span, { pointerType: "mouse", buttons: 0 })
    return { span, td }
  }

  it("sets a tooltip when line-clamped text overflows by at least a line", () => {
    const { td } = mountClampedRow({
      text: "Audit Digest Archiver (nightly snapshot compactor)",
      clientHeight: 42,
      scrollHeight: 69,
      lineHeight: "24px",
      webkitLineClamp: "2",
    })
    expect(td).toHaveAttribute(
      "title",
      "Audit Digest Archiver (nightly snapshot compactor)"
    )
  })

  it("does not set a tooltip on unclipped text whose text-box-trim leaves sub-line slack", () => {
    const { td } = mountClampedRow({
      text: "Catalog Search Indexer",
      clientHeight: 18,
      scrollHeight: 28,
      lineHeight: "24px",
      webkitLineClamp: "2",
    })
    expect(td).not.toHaveAttribute("title")
  })
})
