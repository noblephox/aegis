import { act, renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const push = vi.fn()
const replace = vi.fn()
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, back: vi.fn() }),
  usePathname: () => "/edit",
  useSearchParams: () => new URLSearchParams(),
}))

import {
  useCloseGuard,
  useGuardedPush,
  useLeaveGuard,
} from "@/components/kit/leave-guard"
import { useSearchState } from "@/hooks/use-search-state"

describe("guarded navigation from code (C3)", () => {
  it("asks a dirty editor instead of navigating; goes straight when clean", () => {
    window.history.replaceState(null, "", "/edit")
    push.mockClear()
    const { result, rerender } = renderHook(
      ({ dirty }) => ({ guard: useLeaveGuard(dirty), go: useGuardedPush() }),
      { initialProps: { dirty: true } }
    )
    act(() => result.current.go("/nodes"))
    expect(push).not.toHaveBeenCalled()
    expect(result.current.guard.leaveTo).toBe("/nodes")

    act(() => result.current.guard.cancel())
    rerender({ dirty: false })
    act(() => result.current.go("/nodes"))
    expect(push).toHaveBeenCalledWith("/nodes")
  })

  it("asks a dirty dialog (useCloseGuard) before navigating via useGuardedPush", () => {
    window.history.replaceState(null, "", "/demo/rules")
    push.mockClear()
    replace.mockClear()
    const onOpenChange = vi.fn()
    const { result, rerender } = renderHook(
      ({ open, dirty }) => ({
        guard: useCloseGuard({ open, onOpenChange, dirty }),
        go: useGuardedPush(),
      }),
      { initialProps: { open: true, dirty: true } }
    )

    act(() => result.current.go("/demo/activity"))
    expect(push).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.guard.asking).toBe(true)

    act(() => result.current.guard.cancel())
    expect(result.current.guard.asking).toBe(false)
    expect(onOpenChange).not.toHaveBeenCalled()

    act(() => result.current.go("/demo/activity"))
    expect(result.current.guard.asking).toBe(true)
    act(() => result.current.guard.confirm())
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(replace).toHaveBeenCalledWith("/demo/activity")

    push.mockClear()
    replace.mockClear()
    rerender({ open: true, dirty: false })
    act(() => result.current.go("/demo/activity"))
    expect(push).toHaveBeenCalledWith("/demo/activity")
  })

  it("asks a dirty dialog (useCloseGuard) on Browser Back (popstate)", () => {
    window.history.replaceState(null, "", "/demo/rules?inspect=rule-002")
    const goSpy = vi.spyOn(window.history, "go").mockImplementation(() => {})
    const onOpenChange = vi.fn()
    const { result, unmount } = renderHook(() =>
      useCloseGuard({ open: true, onOpenChange, dirty: true })
    )
    expect(window.history.state).toMatchObject({ __kitLeaveGuard: true })

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(result.current.asking).toBe(true)
    expect(onOpenChange).not.toHaveBeenCalled()

    act(() => result.current.cancel())
    expect(result.current.asking).toBe(false)

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(result.current.asking).toBe(true)
    act(() => result.current.confirm())
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(goSpy).toHaveBeenCalledWith(-2)

    goSpy.mockRestore()
    unmount()
  })
})

describe("useSearchState keeps the history entry's state (C4)", () => {
  it("does not wipe LeaveGuard's mark when it writes the URL", () => {
    window.history.replaceState({ __kitLeaveGuard: true }, "", "/edit")
    const { result } = renderHook(() => useSearchState({ tab: "general" }))
    act(() => result.current[1]({ tab: "alerts" }))
    expect(window.history.state).toMatchObject({ __kitLeaveGuard: true })
  })

  it("strips Next.js internal __NA/_N markers while preserving LeaveGuard's mark", () => {
    window.history.replaceState(
      {
        __NA: true,
        _N: true,
        __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: [] },
        __kitLeaveGuard: true,
      },
      "",
      "/edit"
    )
    const { result } = renderHook(() => useSearchState({ tab: "general" }))
    act(() => result.current[1]({ tab: "alerts" }))
    expect(window.history.state).toEqual({ __kitLeaveGuard: true })
  })

  it("namespaces query params with optional prefix so multiple tables share a URL", () => {
    window.history.replaceState(null, "", "/edit")
    const a = renderHook(() =>
      useSearchState({ page: "1", q: "" }, { prefix: "orders" })
    )
    const b = renderHook(() =>
      useSearchState({ page: "1", q: "" }, { prefix: "audit" })
    )
    act(() => a.result.current[1]({ page: "2", q: "paid" }))
    act(() => b.result.current[1]({ page: "3", q: "err" }))
    expect(window.location.search).toBe(
      "?orders_page=2&orders_q=paid&audit_page=3&audit_q=err"
    )
    expect(a.result.current[0]).toEqual({ page: "2", q: "paid" })
    expect(b.result.current[0]).toEqual({ page: "3", q: "err" })
  })
})

describe("downloads are not navigation (kit 3.0.2)", () => {
  const click = (attrs: Record<string, string>) => {
    const a = document.createElement("a")
    for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v)
    a.textContent = "x"
    document.body.append(a)
    // jsdom has no navigation: stop the default after the guard has run.
    const stop = (event: Event) => event.preventDefault()
    window.addEventListener("click", stop)
    act(() => a.click())
    window.removeEventListener("click", stop)
    a.remove()
  }

  it("a download link or a blob:/data: URL never asks a dirty editor", () => {
    window.history.replaceState(null, "", "/edit")
    const { result } = renderHook(() => useLeaveGuard(true))
    click({ href: "/files/cert.pem", download: "cert.pem" })
    click({ href: `blob:${window.location.origin}/0b3f`, download: "" })
    click({ href: `blob:${window.location.origin}/0b3f` })
    click({ href: "data:text/plain,hello" })
    expect(result.current.leaveTo).toBeNull()
    // A plain link to another page still asks.
    click({ href: "/nodes" })
    expect(result.current.leaveTo).toBe("/nodes")
  })
})
