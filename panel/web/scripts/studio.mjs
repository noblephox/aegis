#!/usr/bin/env node
/**
 * The studio's one rule (components/studio/studio.tsx): every commit carries
 * an empty `/studio`. Zero dependencies.
 *
 *   node scripts/studio.mjs check   fails when app/studio holds work
 *   node scripts/studio.mjs reset   puts app/studio back to empty
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "app",
  "studio"
)
const PAGE = join(DIR, "page.tsx")
/** The only files an empty studio has. layout.tsx is the kit's; page.tsx is below. */
const KEEP = new Set(["layout.tsx", "page.tsx"])

export const EMPTY_PAGE = `import { Studio } from "@/components/studio/studio"

/**
 * Empty on every commit. To judge a look in the real app, build it here out
 * of Specimens (components/studio/studio.tsx) and tweaks
 * (components/studio/tweaks.tsx); extra files go beside this one. Before
 * committing: npm run studio:reset.
 */
export default function StudioPage() {
  return <Studio />
}
`

function problems() {
  const found = []
  const extra = readdirSync(DIR).filter((name) => !KEEP.has(name))
  if (extra.length) found.push(`work files in app/studio: ${extra.join(", ")}`)
  if (!existsSync(PAGE) || readFileSync(PAGE, "utf8") !== EMPTY_PAGE)
    found.push("app/studio/page.tsx is not the empty page")
  return found
}

const command = process.argv[2]
if (command === "reset") {
  for (const name of readdirSync(DIR))
    if (!KEEP.has(name))
      rmSync(join(DIR, name), { recursive: true, force: true })
  writeFileSync(PAGE, EMPTY_PAGE)
  console.log("Studio is empty.")
} else if (command === "check") {
  const found = problems()
  if (found.length) {
    console.error(
      `Studio is not empty:\n  ${found.join("\n  ")}\nRun: npm run studio:reset`
    )
    process.exit(1)
  }
  console.log("Studio is empty.")
} else {
  console.error("Usage: node scripts/studio.mjs check | reset")
  process.exit(1)
}
