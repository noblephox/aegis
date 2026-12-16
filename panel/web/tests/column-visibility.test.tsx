import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react"
import { renderToString } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { DataTable, type Columns } from "@/components/kit/data-table"
import { ListTable, type ListColumn } from "@/components/kit/list-table"
import { TablePrefsProvider } from "@/components/kit/table-prefs-provider"
import { useColumnVisibility } from "@/hooks/use-column-visibility"
import { usePageSizePref } from "@/hooks/use-page-size-pref"
import {
  COLUMN_PREFS_COOKIE,
  COLUMN_PREFS_PREFIX,
  MAX_COOKIE_BYTES,
  columnPrefsCookieName,
  effectiveHidden,
  parseColumnPrefsCookie,
  parseHidden,
  readColumnPrefs,
  resetColumnPrefsCache,
  safeStorage,
  serializeHidden,
  syncColumnPrefsCookie,
  writeColumnPrefs,
} from "@/lib/column-prefs"
import {
  PAGE_SIZE_PREFS_COOKIE,
  PAGE_SIZE_PREFS_PREFIX,
  pageSizePrefsCookieName,
  parsePageSizePrefsCookie,
  readPageSizeFromCookie,
  resetPageSizePrefsCache,
  syncPageSizeCookie,
} from "@/lib/page-size-prefs"

const KEY = `${COLUMN_PREFS_PREFIX}t`

function readCookieValue(name: string): string | undefined {
  const prefix = `${name}=`
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length)
  }
  return undefined
}

function clearPrefsCookies() {
  document.cookie = `${COLUMN_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
  document.cookie = `${PAGE_SIZE_PREFS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
}

beforeEach(() => {
  window.localStorage.clear()
  resetColumnPrefsCache()
  resetPageSizePrefsCache()
  clearPrefsCookies()
})
afterEach(() => vi.restoreAllMocks())

describe("parseHidden", () => {
  it("reads the current schema", () => {
    expect(parseHidden(serializeHidden(["b", "a", "a"]))).toEqual(["a", "b"])
  })
  it.each([
    ["nothing", null],
    ["empty", ""],
    ["not JSON", "{oops"],
    ["a bare array", '["a"]'],
    ["another version", '{"v":2,"hidden":["a"]}'],
    ["hidden not a list", '{"v":1,"hidden":"a"}'],
    ["null", "null"],
  ])("%s reads as no choice", (_, raw) => {
    expect(parseHidden(raw)).toBeNull()
  })
  it("drops entries that aren't ids", () => {
    expect(parseHidden('{"v":1,"hidden":["a",3,null,"b"]}')).toEqual(["a", "b"])
  })
})

describe("effectiveHidden", () => {
  it("uses the defaults until a choice is stored", () => {
    expect(effectiveHidden(null, ["c"], ["b", "c"])).toEqual(["c"])
    expect(effectiveHidden([], ["c"], ["b", "c"])).toEqual([])
  })
  it("never hides a column that may not be hidden, nor unknown ids", () => {
    expect(effectiveHidden(["name", "gone", "b"], [], ["b"])).toEqual(["b"])
  })
})

describe("storage", () => {
  it("round-trips and notifies through the cache", () => {
    writeColumnPrefs("t", ["x"])
    expect(window.localStorage.getItem(KEY)).toBe('{"v":1,"hidden":["x"]}')
    resetColumnPrefsCache()
    expect(parseHidden(readColumnPrefs("t"))).toEqual(["x"])
    writeColumnPrefs("t", null)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it("survives storage that throws on every call", () => {
    const broken = {
      getItem: () => {
        throw new Error("SecurityError")
      },
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: () => {
        throw new Error("SecurityError")
      },
    }
    expect(readColumnPrefs("t", broken)).toBeNull()
    // The write fails, the choice lives in memory for this page load.
    expect(() => writeColumnPrefs("t", ["x"], broken)).not.toThrow()
    expect(parseHidden(readColumnPrefs("t", broken))).toEqual(["x"])
  })

  it("has no storage when touching localStorage throws", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError")
    })
    expect(safeStorage()).toBeNull()
    expect(readColumnPrefs("t")).toBeNull()
  })

  it("follows another tab's change (storage event)", () => {
    const { result } = renderHook(() =>
      useColumnVisibility("t", [{ id: "a", label: "A" }])
    )
    expect(result.current.isVisible("a")).toBe(true)
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: KEY,
          newValue: serializeHidden(["a"]),
        })
      )
    })
    expect(result.current.isVisible("a")).toBe(false)
  })
})

const OPTIONS = [
  { id: "name", label: "Name", hideable: false },
  { id: "region", label: "Region" },
  { id: "items", label: "Items" },
]

describe("useColumnVisibility", () => {
  it("server-renders the defaults, whatever is stored (no hydration mismatch)", () => {
    window.localStorage.setItem(KEY, serializeHidden(["region"]))
    function Probe() {
      const v = useColumnVisibility("t", OPTIONS, ["items"])
      return <span>{[...v.hidden].join(",")}</span>
    }
    expect(renderToString(<Probe />)).toContain("items")
    // The browser then applies the stored choice.
    render(<Probe />)
    expect(screen.getByText("region")).toBeInTheDocument()
  })

  it("server-renders hidden columns from TablePrefsProvider cookie snapshot (zero reload blip)", () => {
    const parsed = parseColumnPrefsCookie(
      encodeURIComponent(JSON.stringify({ t: ["region"] }))
    )
    function Probe() {
      const v = useColumnVisibility("t", OPTIONS, [])
      return <span>{[...v.hidden].join(",")}</span>
    }
    expect(
      renderToString(
        <TablePrefsProvider initialColumns={parsed}>
          <Probe />
        </TablePrefsProvider>
      )
    ).toContain("region")
  })

  it("corrupt storage falls back to the defaults", () => {
    window.localStorage.setItem(KEY, "{not json")
    const { result } = renderHook(() =>
      useColumnVisibility("t", OPTIONS, ["items"])
    )
    expect([...result.current.hidden]).toEqual(["items"])
    expect(result.current.customised).toBe(false)
  })

  it("hides, shows, resets; refuses to hide a non-hideable column", () => {
    const { result } = renderHook(() => useColumnVisibility("t", OPTIONS))
    act(() => result.current.setVisible("region", false))
    expect(result.current.isVisible("region")).toBe(false)
    expect(result.current.customised).toBe(true)
    act(() => result.current.setVisible("name", false))
    expect(result.current.isVisible("name")).toBe(true)
    act(() => result.current.reset())
    expect(result.current.hidden.size).toBe(0)
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it("does nothing without a table key", () => {
    const { result } = renderHook(() => useColumnVisibility(null, OPTIONS))
    act(() => result.current.setVisible("region", false))
    expect(result.current.isVisible("region")).toBe(true)
  })
})

type Row = { name: string; region: string; items: number }
const ROWS: Row[] = [
  { name: "alpha", region: "RU", items: 3 },
  { name: "beta", region: "EU", items: 5 },
]

describe("the tables", () => {
  it("DataTable: stored choice hides the column; the menu shows it again", async () => {
    window.localStorage.setItem(
      `${COLUMN_PREFS_PREFIX}dt`,
      serializeHidden(["region"])
    )
    const columns: Columns<Row> = [
      { accessorKey: "name", header: "Name", meta: { hideable: false } },
      { accessorKey: "region", header: "Region" },
      { accessorKey: "items", header: "Items" },
    ]
    const { container } = render(
      <DataTable
        columns={columns}
        data={ROWS}
        getRowId={(r) => r.name}
        columnsKey="dt"
        empty="none"
      />
    )
    expect(screen.queryByRole("columnheader", { name: /Region/ })).toBeNull()
    expect(screen.queryByText("RU")).toBeNull()
    fireEvent.contextMenu(container.querySelector("thead")!, {
      clientX: 120,
      clientY: 120,
    })
    const region = await screen.findByRole("checkbox", {
      name: "Region",
    })
    expect(screen.getByRole("checkbox", { name: "Name" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
    fireEvent.click(region)
    expect(screen.getByText("RU")).toBeInTheDocument()
    expect(
      parseHidden(window.localStorage.getItem(`${COLUMN_PREFS_PREFIX}dt`))
    ).toEqual([])
  })

  it("ListTable: hides the column in head and body, the link moves on", () => {
    window.localStorage.setItem(
      `${COLUMN_PREFS_PREFIX}lt`,
      serializeHidden(["region"])
    )
    const columns: ListColumn<Row>[] = [
      { id: "region", header: "Region", cell: (r) => r.region },
      { id: "name", header: "Name", cell: (r) => r.name },
    ]
    render(
      <ListTable
        label="Rows"
        columns={columns}
        rows={ROWS}
        getRowId={(r) => r.name}
        rowHref={(r) => `/r/${r.name}`}
        rowLabel={(r) => `Open ${r.name}`}
        columnsKey="lt"
        empty="none"
      />
    )
    expect(screen.queryByText("RU")).toBeNull()
    expect(screen.getAllByRole("columnheader")).toHaveLength(1)
    // The link sits in the first shown cell, the name.
    const link = screen.getByRole("link", { name: "Open alpha" })
    expect(link.closest("td")).toHaveTextContent("alpha")
  })
})

describe("GEN-99 SSR table preference cookie hardening", () => {
  it("scopes cookie names by app slug with an 'ashy' fallback", () => {
    expect(COLUMN_PREFS_COOKIE).toMatch(/^ashy_cols_[a-z0-9-]+$/)
    expect(PAGE_SIZE_PREFS_COOKIE).toMatch(/^ashy_page_sizes_[a-z0-9-]+$/)
    expect(columnPrefsCookieName("Ops Console 2")).toBe(
      "ashy_cols_ops-console-2"
    )
    expect(pageSizePrefsCookieName("Billing Admin")).toBe(
      "ashy_page_sizes_billing-admin"
    )
    expect(columnPrefsCookieName("Ops Console 2")).not.toBe(
      columnPrefsCookieName("Billing Admin")
    )
    expect(columnPrefsCookieName("!!!")).toBe("ashy_cols_ashy")
    expect(pageSizePrefsCookieName("")).toBe("ashy_page_sizes_ashy")
  })

  it("rejects prototype keys safely and keeps parsed cookie maps RSC-serializable", () => {
    const rawCols = encodeURIComponent(
      '{"__proto__":["a"],"constructor":["b"],"prototype":["c"],"items":["region"]}'
    )
    const parsedCols = parseColumnPrefsCookie(rawCols)
    expect(Object.getPrototypeOf(parsedCols)).toBe(Object.prototype)
    expect(Object.hasOwn(parsedCols, "__proto__")).toBe(false)
    expect(Object.hasOwn(parsedCols, "constructor")).toBe(false)
    expect(Object.hasOwn(parsedCols, "prototype")).toBe(false)
    expect(parsedCols.items).toEqual(["region"])

    const rawSizes = encodeURIComponent(
      '{"__proto__":50,"constructor":25,"prototype":10,"items":50}'
    )
    const parsedSizes = parsePageSizePrefsCookie(rawSizes)
    expect(Object.getPrototypeOf(parsedSizes)).toBe(Object.prototype)
    expect(Object.hasOwn(parsedSizes, "constructor")).toBe(false)
    expect(readPageSizeFromCookie(rawSizes, "constructor")).toBeUndefined()
    expect(readPageSizeFromCookie(rawSizes, "toString")).toBeUndefined()
    expect(readPageSizeFromCookie(rawSizes, "items")).toBe(50)

    const { result: colResult } = renderHook(
      () => useColumnVisibility("constructor", OPTIONS, ["items"]),
      {
        wrapper: ({ children }) => (
          <TablePrefsProvider
            initialColumns={parsedCols}
            initialPageSizes={parsedSizes}
          >
            {children}
          </TablePrefsProvider>
        ),
      }
    )
    expect([...colResult.current.hidden]).toEqual(["items"])

    const { result: sizeResult } = renderHook(
      () => usePageSizePref("constructor", 20),
      {
        wrapper: ({ children }) => (
          <TablePrefsProvider
            initialColumns={parsedCols}
            initialPageSizes={parsedSizes}
          >
            {children}
          </TablePrefsProvider>
        ),
      }
    )
    expect(sizeResult.current[0]).toBe(20)
  })

  it("evicts oldest table keys to keep encoded column & page-size cookies <= 3800 bytes and skips oversized single entries", () => {
    // Seed several large table entries totaling > 3800 encoded bytes.
    const bigColIds = Array.from(
      { length: 24 },
      (_, i) => `very_long_column_identifier_${String(i).padStart(2, "0")}`
    )
    for (let i = 0; i < 8; i++) {
      syncColumnPrefsCookie(`table_${i}`, bigColIds)
    }
    syncColumnPrefsCookie("0", ["region"])

    const colCookie = readCookieValue(COLUMN_PREFS_COOKIE)
    expect(colCookie).toBeDefined()
    expect(colCookie!.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES)
    const colMap = parseColumnPrefsCookie(colCookie)
    // Just-written key ("0", even though numeric!) is preserved; oldest key was evicted.
    expect(colMap["0"]).toEqual(["region"])
    expect(colMap["table_0"]).toBeUndefined()

    // Single entry exceeding 3800 bytes must be skipped without corrupting the existing cookie.
    const hugeEntry = Array.from(
      { length: 250 },
      (_, i) => `oversized_column_name_${String(i).padStart(3, "0")}`
    )
    syncColumnPrefsCookie("huge_table", hugeEntry)
    const afterHuge = readCookieValue(COLUMN_PREFS_COOKIE)
    expect(afterHuge).toBe(colCookie)

    // Same 3800-byte cap for page-size cookies.
    for (let i = 0; i < 12; i++) {
      syncPageSizeCookie(`${"k".repeat(360)}_${i}`, 50)
    }
    syncPageSizeCookie("recent_table", 100)
    const sizeCookie = readCookieValue(PAGE_SIZE_PREFS_COOKIE)
    expect(sizeCookie).toBeDefined()
    expect(sizeCookie!.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES)
    const sizeMap = parsePageSizePrefsCookie(sizeCookie)
    expect(sizeMap["recent_table"]).toBe(100)

    // Single oversized page-size key (> 3800 bytes) skips writing without wiping existing cookie.
    syncPageSizeCookie("x".repeat(4000), 25)
    expect(readCookieValue(PAGE_SIZE_PREFS_COOKIE)).toBe(sizeCookie)
  })

  it("backfills empty localStorage from SSR cookie on mount without wiping the cookie, and still honors reset()", () => {
    syncColumnPrefsCookie("t", ["region"])
    const initialCookie = readCookieValue(COLUMN_PREFS_COOKIE)
    const parsed = parseColumnPrefsCookie(initialCookie)

    const { result } = renderHook(() => useColumnVisibility("t", OPTIONS, []), {
      wrapper: ({ children }) => (
        <TablePrefsProvider initialColumns={parsed}>
          {children}
        </TablePrefsProvider>
      ),
    })

    expect([...result.current.hidden]).toEqual(["region"])
    expect(readCookieValue(COLUMN_PREFS_COOKIE)).toBe(initialCookie)
    expect(parseHidden(window.localStorage.getItem(KEY))).toEqual(["region"])

    // Explicit reset must still clear state, localStorage, and cookie.
    act(() => result.current.reset())
    expect([...result.current.hidden]).toEqual([])
    expect(window.localStorage.getItem(KEY)).toBeNull()
    expect(readCookieValue(COLUMN_PREFS_COOKIE)).toBeUndefined()
  })

  it("preserves SSR column cookie and keeps in-memory + cookie updates working when localStorage throws SecurityError", () => {
    syncColumnPrefsCookie("t", ["region"])
    const initialCookie = readCookieValue(COLUMN_PREFS_COOKIE)
    const parsed = parseColumnPrefsCookie(initialCookie)

    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError")
    })

    const { result } = renderHook(() => useColumnVisibility("t", OPTIONS, []), {
      wrapper: ({ children }) => (
        <TablePrefsProvider initialColumns={parsed}>
          {children}
        </TablePrefsProvider>
      ),
    })

    expect([...result.current.hidden]).toEqual(["region"])
    expect(readCookieValue(COLUMN_PREFS_COOKIE)).toBe(initialCookie)

    act(() => result.current.setVisible("items", false))
    expect([...result.current.hidden].sort()).toEqual(["items", "region"])
    expect(
      parseColumnPrefsCookie(readCookieValue(COLUMN_PREFS_COOKIE)).t
    ).toEqual(["items", "region"])
  })

  it("backfills empty localStorage from SSR page-size cookie and survives SecurityError without wiping cookie", () => {
    syncPageSizeCookie("t", 50)
    const initialCookie = readCookieValue(PAGE_SIZE_PREFS_COOKIE)
    const parsed = parsePageSizePrefsCookie(initialCookie)

    const { result, unmount } = renderHook(() => usePageSizePref("t", 20), {
      wrapper: ({ children }) => (
        <TablePrefsProvider initialPageSizes={parsed}>
          {children}
        </TablePrefsProvider>
      ),
    })
    expect(result.current[0]).toBe(50)
    expect(readCookieValue(PAGE_SIZE_PREFS_COOKIE)).toBe(initialCookie)
    expect(window.localStorage.getItem(`${PAGE_SIZE_PREFS_PREFIX}t`)).toBe("50")
    unmount()

    // Now test SecurityError when localStorage is inaccessible.
    resetPageSizePrefsCache()
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError")
    })

    const { result: restricted } = renderHook(() => usePageSizePref("t", 20), {
      wrapper: ({ children }) => (
        <TablePrefsProvider initialPageSizes={parsed}>
          {children}
        </TablePrefsProvider>
      ),
    })
    expect(restricted.current[0]).toBe(50)
    expect(readCookieValue(PAGE_SIZE_PREFS_COOKIE)).toBe(initialCookie)

    act(() => restricted.current[1](100))
    expect(restricted.current[0]).toBe(100)
    expect(
      parsePageSizePrefsCookie(readCookieValue(PAGE_SIZE_PREFS_COOKIE)).t
    ).toBe(100)
  })
})
