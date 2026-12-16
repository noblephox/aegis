import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

let mockPathname = "/certs/5f3a9c0d1e2b4a6f8c7d9e0f1a2b3c4d5e6f7a8b"

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))

import { ShellBreadcrumb } from "@/components/kit/shell-nav"

const groups = [
  {
    label: "Access",
    items: [
      { href: "/certs", label: "Certificates" },
      { href: "/demo/executions", label: "Executions" },
      { href: "/demo/groups", label: "Alert groups" },
    ],
  },
]

describe("breadcrumb ids wait for their name (kit 3.0.2)", () => {
  it("holds a hex serial's place, invisible, until a page names it", () => {
    mockPathname = "/certs/5f3a9c0d1e2b4a6f8c7d9e0f1a2b3c4d5e6f7a8b"
    const serial = "5f3a9c0d1e2b4a6f8c7d9e0f1a2b3c4d5e6f7a8b"
    const { rerender } = render(<ShellBreadcrumb groups={groups} home="/" />)
    const pending = screen.getByText(serial)
    expect(pending.className).toContain("invisible")
    expect(pending.getAttribute("aria-hidden")).toBe("true")
    rerender(
      <ShellBreadcrumb
        groups={groups}
        home="/"
        labels={{ [serial]: "ops-laptop" }}
      />
    )
    expect(screen.getByText("ops-laptop")).toBeVisible()
  })

  it("holds prefixed record slugs (run-0240, grp-us-ingest) pending until named", () => {
    mockPathname = "/demo/executions/US-EAST/run-0240"
    const { rerender, unmount } = render(
      <ShellBreadcrumb
        groups={groups}
        home="/demo"
        hidden={["/demo/executions/US-EAST"]}
      />
    )
    const pendingRun = screen.getByText("run-0240")
    expect(pendingRun.className).toContain("invisible")
    rerender(
      <ShellBreadcrumb
        groups={groups}
        home="/demo"
        hidden={["/demo/executions/US-EAST"]}
        labels={{ "run-0240": "ledger_core · run-0240" }}
      />
    )
    expect(
      document.querySelector('[data-slot="breadcrumb-page"]')
    ).toHaveTextContent("ledger_core · run-0240")
    unmount()

    mockPathname = "/demo/groups/grp-us-ingest"
    render(<ShellBreadcrumb groups={groups} home="/demo" />)
    expect(screen.getByText("grp-us-ingest").className).toContain("invisible")
  })

  it("renders a labelled crumb (e.g. NotFoundCrumb) even when pathname matches no nav section", () => {
    mockPathname = "/demo/nope"
    const { rerender } = render(<ShellBreadcrumb groups={groups} home="/demo" />)
    expect(document.querySelector('[data-slot="breadcrumb"]')).toBeNull()
    rerender(
      <ShellBreadcrumb
        groups={groups}
        home="/demo"
        labels={{ nope: "Not found" }}
      />
    )
    expect(
      document.querySelector('[data-slot="breadcrumb-page"]')
    ).toHaveTextContent("Not found")
  })

  it("matches hidden breadcrumb paths case-insensitively", () => {
    mockPathname = "/demo/executions/eu-west/run-0221"
    render(
      <ShellBreadcrumb
        groups={groups}
        home="/demo"
        hidden={["/demo/executions/EU-WEST"]}
        labels={{ "run-0221": "quota_core · run-0221" }}
      />
    )
    expect(screen.queryByText(/eu-west/i)).toBeNull()
    expect(
      document.querySelector('[data-slot="breadcrumb-page"]')
    ).toHaveTextContent("quota_core · run-0221")
  })
})
