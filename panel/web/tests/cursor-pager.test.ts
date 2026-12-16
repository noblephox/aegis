import { act, renderHook } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { useCursorPager } from "@/hooks/use-cursor-pager"

describe("useCursorPager", () => {
  it("starts on page 1 with no cursor", () => {
    const { result } = renderHook(() => useCursorPager("a"))
    expect(result.current).toMatchObject({
      cursor: null,
      page: 1,
      offset: 0,
      hasPrev: false,
    })
  })

  it("walks forward, keeps offsets, and pops back to the exact page", () => {
    const { result } = renderHook(() => useCursorPager("a"))
    act(() => result.current.next("c2", 50))
    expect(result.current).toMatchObject({
      cursor: "c2",
      page: 2,
      offset: 50,
      hasPrev: true,
    })
    act(() => result.current.next("c3", 50))
    expect(result.current).toMatchObject({ cursor: "c3", page: 3, offset: 100 })
    act(() => result.current.prev())
    expect(result.current).toMatchObject({ cursor: "c2", page: 2, offset: 50 })
    act(() => result.current.prev())
    act(() => result.current.prev()) // already on page 1: no-op
    expect(result.current).toMatchObject({ cursor: null, page: 1, offset: 0 })
  })

  it("ignores a missing next cursor (last page)", () => {
    const { result } = renderHook(() => useCursorPager("a"))
    act(() => result.current.next(null, 50))
    act(() => result.current.next(undefined, 50))
    expect(result.current.page).toBe(1)
  })

  it("a new reset key (new filters) starts over at page 1", () => {
    const { result, rerender } = renderHook(({ key }) => useCursorPager(key), {
      initialProps: { key: "a" },
    })
    act(() => result.current.next("c2", 50))
    rerender({ key: "b" })
    expect(result.current).toMatchObject({ cursor: null, page: 1, offset: 0 })
  })

  it("reset() returns to page 1 under the same key", () => {
    const { result } = renderHook(() => useCursorPager("a"))
    act(() => result.current.next("c2", 20))
    act(() => result.current.reset())
    expect(result.current).toMatchObject({ cursor: null, page: 1 })
  })
})
