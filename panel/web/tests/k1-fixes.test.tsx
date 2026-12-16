import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean
  }) => {
    void _prefetch
    // eslint-disable-next-line no-restricted-syntax -- test stand-in for next/link
    return <a href={href} {...rest} />
  },
}))

import { CappedList } from "@/components/kit/capped-list"
import CodeEditorImpl from "@/components/kit/code-editor-impl"
import { EntityRow } from "@/components/widgets/entity-row"
import { TreeList, type TreeNode } from "@/components/widgets/tree-list"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("K1 regression guards", () => {
  it("K1-10: TreeList supports ArrowUp/ArrowDown and ArrowLeft/ArrowRight from the fold chevron without double-stepping from RowLink", () => {
    const nodes: TreeNode[] = [
      { key: "root", parent: null, title: "BasePolicy", href: "/p/root" },
      { key: "eu", parent: "root", title: "EU Core SLA", href: "/p/eu" },
      { key: "pay", parent: "eu", title: "EU Tier-1 Payments", href: "/p/pay" },
      { key: "us", parent: null, title: "US Ingest", href: "/p/us" },
    ]

    render(<TreeList label="Policies" nodes={nodes} />)

    const rootChevron = screen.getByRole("button", { name: "Fold BasePolicy" })
    const euChevron = screen.getByRole("button", { name: "Fold EU Core SLA" })
    const rootLink = screen.getByRole("link", { name: "Open BasePolicy" })
    const euLink = screen.getByRole("link", { name: "Open EU Core SLA" })
    const payLink = screen.getByRole("link", {
      name: "Open EU Tier-1 Payments",
    })
    const usLink = screen.getByRole("link", { name: "Open US Ingest" })

    // ArrowDown from the fold chevron moves focus to the next row
    rootChevron.focus()
    fireEvent.keyDown(rootChevron, { key: "ArrowDown" })
    expect(euLink).toHaveFocus()

    // ArrowUp from a child row's fold chevron moves focus to the previous row
    euChevron.focus()
    fireEvent.keyDown(euChevron, { key: "ArrowUp" })
    expect(rootLink).toHaveFocus()

    // ArrowDown from the row link advances by exactly one row (no double step)
    fireEvent.keyDown(rootLink, { key: "ArrowDown" })
    expect(euLink).toHaveFocus()

    // ArrowLeft on an open chevron folds the branch; ArrowDown then skips the hidden child
    euChevron.focus()
    fireEvent.keyDown(euChevron, { key: "ArrowLeft" })
    const unfoldEu = screen.getByRole("button", { name: "Unfold EU Core SLA" })
    expect(unfoldEu).toHaveAttribute("aria-expanded", "false")
    expect(unfoldEu).toHaveFocus()

    fireEvent.keyDown(unfoldEu, { key: "ArrowDown" })
    expect(usLink).toHaveFocus()

    // ArrowLeft on a folded chevron moves focus to the parent row
    unfoldEu.focus()
    fireEvent.keyDown(unfoldEu, { key: "ArrowLeft" })
    expect(rootLink).toHaveFocus()

    // ArrowRight on a folded chevron unfolds it; a second ArrowRight enters its first child
    unfoldEu.focus()
    fireEvent.keyDown(unfoldEu, { key: "ArrowRight" })
    const refoldedEu = screen.getByRole("button", { name: "Fold EU Core SLA" })
    expect(refoldedEu).toHaveAttribute("aria-expanded", "true")
    fireEvent.keyDown(refoldedEu, { key: "ArrowRight" })
    expect(
      screen.getByRole("link", { name: "Open EU Tier-1 Payments" })
    ).toHaveFocus()
    expect(payLink).toBeTruthy()
  })

  it("K1-11: RowLink moves focus with ArrowUp/ArrowDown across EntityRow items inside <ul><li> and CappedList", () => {
    const streams = [
      { id: "s1", name: "EU-WEST · ledger_core" },
      { id: "s2", name: "EU-WEST · session_core" },
      { id: "s3", name: "EU-WEST · pricing_core" },
    ]

    render(
      <div>
        <ul aria-label="Matched streams">
          {streams.map((s) => (
            <li key={s.id}>
              <EntityRow
                href={`/demo/reports/streams/${s.id}`}
                name={s.name}
                facts={["1.20% errors"]}
              />
            </li>
          ))}
        </ul>
        <CappedList
          items={streams}
          cap={6}
          noun="streams"
          aria-label="Capped streams"
          getKey={(s) => s.id}
          renderItem={(s) => (
            <EntityRow
              href={`/demo/items/${s.id}`}
              name={`capped-${s.id}`}
              facts={["ok"]}
            />
          )}
        />
      </div>
    )

    // Plain <ul><li><EntityRow /></li></ul> (GroupDetailScreen "Matched streams")
    const s1 = screen.getByRole("link", {
      name: "Open EU-WEST · ledger_core",
    })
    const s2 = screen.getByRole("link", {
      name: "Open EU-WEST · session_core",
    })
    const s3 = screen.getByRole("link", {
      name: "Open EU-WEST · pricing_core",
    })

    s1.focus()
    fireEvent.keyDown(s1, { key: "ArrowUp" })
    expect(s1).toHaveFocus()
    fireEvent.keyDown(s1, { key: "ArrowDown" })
    expect(s2).toHaveFocus()
    fireEvent.keyDown(s2, { key: "ArrowDown" })
    expect(s3).toHaveFocus()
    fireEvent.keyDown(s3, { key: "ArrowDown" })
    expect(s3).toHaveFocus()
    fireEvent.keyDown(s3, { key: "ArrowUp" })
    expect(s2).toHaveFocus()

    // CappedList with EntityRow (OverviewScreen "Needs attention")
    const c1 = screen.getByRole("link", { name: "Open capped-s1" })
    const c2 = screen.getByRole("link", { name: "Open capped-s2" })
    c1.focus()
    fireEvent.keyDown(c1, { key: "ArrowDown" })
    expect(c2).toHaveFocus()
    fireEvent.keyDown(c2, { key: "ArrowUp" })
    expect(c1).toHaveFocus()
  })

  it("K1-12: CodeEditorImpl marks unmeasured editors and re-measures via view.requestMeasure() after document.fonts.ready and loadingdone", async () => {
    let resolveFonts!: () => void
    const ready = new Promise<void>((resolve) => {
      resolveFonts = resolve
    })
    const listeners = new Map<string, Set<EventListener>>()
    const fakeFonts = {
      ready,
      addEventListener: vi.fn((type: string, cb: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(cb)
      }),
      removeEventListener: vi.fn((type: string, cb: EventListener) => {
        listeners.get(type)?.delete(cb)
      }),
    }
    const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts")
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: fakeFonts,
    })

    try {
      const support = { extensions: () => [], indent: 4 }
      const { container, unmount } = render(
        <CodeEditorImpl
          label="Transform (Python)"
          value={"def transform(record):\n    return record\n"}
          support={support}
          minHeight="8rem"
        />
      )

      const cmRoot = container.querySelector<HTMLElement>(".cm-editor")!
      expect(cmRoot).toHaveAttribute("data-cm-unmeasured", "true")

      const view = EditorView.findFromDOM(cmRoot)!
      const measureSpy = vi.spyOn(view, "requestMeasure")

      await act(async () => {
        resolveFonts()
        await ready
      })
      expect(measureSpy).toHaveBeenCalled()

      // Late font loads (loadingdone) also trigger a re-measure
      measureSpy.mockClear()
      act(() => {
        for (const cb of listeners.get("loadingdone") ?? []) {
          cb(new Event("loadingdone"))
        }
      })
      expect(measureSpy).toHaveBeenCalledTimes(1)

      unmount()
      expect(fakeFonts.removeEventListener).toHaveBeenCalledWith(
        "loadingdone",
        expect.any(Function)
      )
      expect(listeners.get("loadingdone")?.size ?? 0).toBe(0)
    } finally {
      if (originalFonts) {
        Object.defineProperty(document, "fonts", originalFonts)
      } else {
        delete (document as { fonts?: unknown }).fonts
      }
    }
  })
})
