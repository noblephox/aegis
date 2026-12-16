import { describe, expect, it } from "vitest"

import { facet, picksOf } from "@/lib/facets"

const ROWS = [
  { id: 1, status: "failed", kind: "sync", tags: ["canary", "audited"] },
  { id: 2, status: "failed", kind: "billing", tags: ["canary"] },
  { id: 3, status: "paused", kind: "sync", tags: ["audited", "nightly"] },
  { id: 4, status: "active", kind: "billing", tags: [] },
]
const run = (
  status: string[] = [],
  kind: string[] = [],
  tags: string[] = []
) => {
  const out = facet(ROWS, {
    status: { picked: status, of: (r) => r.status },
    kind: { picked: kind, of: (r) => r.kind },
    tags: { picked: tags, of: (r) => r.tags },
  })
  return { ids: out.rows.map((r) => r.id), counts: out.counts }
}

describe("facet", () => {
  it("joins picks of one filter with OR, and filters with AND", () => {
    expect(run(["failed", "paused"]).ids).toEqual([1, 2, 3])
    expect(run(["failed", "paused"], ["sync"]).ids).toEqual([1, 3])
  })

  it("counts what picking an option would give: never its own filter", () => {
    const { counts } = run(["failed"], ["sync"])
    expect(counts.status).toEqual({ failed: 1, paused: 1 })
    expect(counts.kind).toEqual({ sync: 1, billing: 1 })
  })

  it("any: rows with at least one pick; the other options keep their counts", () => {
    const { ids, counts } = run([], [], ["canary"])
    expect(ids).toEqual([1, 2])
    expect(counts.tags).toEqual({ canary: 2, audited: 2, nightly: 1 })
  })

  it("several picks over several values: any of them (OR)", () => {
    const { ids, counts } = run([], [], ["canary", "nightly"])
    expect(ids).toEqual([1, 2, 3])
    // The tags' own picks do not count against them; the others do.
    expect(counts.tags).toEqual({ canary: 2, audited: 2, nightly: 1 })
    expect(counts.status).toEqual({ failed: 2, paused: 1 })
  })

  it("every count is the number of rows picking that option alone gives", () => {
    const base = run(["failed", "paused"], ["sync"], ["audited"])
    for (const kind of ["sync", "billing"])
      expect(base.counts.kind[kind] ?? 0).toBe(
        run(["failed", "paused"], [kind], ["audited"]).ids.length
      )
    for (const tag of ["canary", "nightly"])
      expect(base.counts.tags[tag] ?? 0).toBe(
        run(["failed", "paused"], ["sync"], [tag]).ids.length
      )
  })

  it("reads picks from a comma list and deduplicates repeated tokens", () => {
    expect(picksOf("a,b")).toEqual(["a", "b"])
    expect(picksOf("active,active")).toEqual(["active"])
    expect(picksOf("active,paused,active,,paused")).toEqual([
      "active",
      "paused",
    ])
    expect(picksOf("")).toEqual([])
    expect(picksOf(undefined)).toEqual([])
  })
})
