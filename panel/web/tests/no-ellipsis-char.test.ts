import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"

import { describe, expect, it } from "vitest"

const ROOT = join(__dirname, "..")
const DIRS = ["app", "components", "hooks", "lib"]

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return files(path)
    return /\.(ts|tsx|css)$/.test(entry.name) ? [path] : []
  })
}

describe("three dots, not the ellipsis character", () => {
  it("no source file holds U+2026 (docs/DESIGN_GUIDELINES.md §8)", () => {
    const found = DIRS.flatMap((dir) => files(join(ROOT, dir)))
      .filter((file) => readFileSync(file, "utf8").includes("…"))
      .map((file) => relative(ROOT, file))
    expect(found).toEqual([])
  })
})
