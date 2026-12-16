import { act, renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const { add } = vi.hoisted(() => ({ add: vi.fn() }))
vi.mock("@/components/ui/toast", () => ({ toast: { add } }))

import { useBulkRunner } from "@/components/kit/bulk-bar"

describe("useBulkRunner", () => {
  it("says a failure once, as an error toast, when given `failed`", async () => {
    const { result } = renderHook(() => useBulkRunner())
    await act(() =>
      result.current.run("pause", () => Promise.reject(new Error("boom")), {
        failed: "Could not pause 3 items",
      })
    )
    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not pause 3 items",
        type: "error",
      })
    )
    expect(result.current.busy).toBeNull()
  })

  it("rethrows without `failed`, for a ConfirmDialog to show", async () => {
    add.mockClear()
    const { result } = renderHook(() => useBulkRunner())
    await expect(
      act(() =>
        result.current.run("delete", () => Promise.reject(new Error("boom")))
      )
    ).rejects.toThrow("boom")
    expect(add).not.toHaveBeenCalled()
  })
})
