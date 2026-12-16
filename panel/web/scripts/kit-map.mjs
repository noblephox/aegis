#!/usr/bin/env node
/**
 * The kit's blast-radius lookup (zero dependencies). Families and their
 * invariants are written once in docs/KIT_MAP.md; who depends on what is read
 * from the imports, so it cannot go stale.
 *
 *   node scripts/kit-map.mjs <name|path>   what a change to this file can reach
 *   node scripts/kit-map.mjs --check       every kit and widget file is in one family and is used
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SOURCE_DIRS = ["app", "components", "hooks", "lib", "tests", "e2e"]
const MAP = "docs/KIT_MAP.md"
const rel = (file) => relative(ROOT, file).split(sep).join("/")

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(ts|tsx|css)$/.test(name) ? [path] : []
  })
}

function resolveImport(from, spec) {
  let base
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2))
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec)
  else return null
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  return null
}

/** file → the files that import it. */
function graph() {
  const importers = new Map()
  const files = SOURCE_DIRS.flatMap((d) => walk(join(ROOT, d)))
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    const specs = [
      ...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
    ].map((m) => m[1])
    for (const spec of specs) {
      const target = resolveImport(file, spec)
      if (!target) continue
      if (!importers.has(target)) importers.set(target, new Set())
      importers.get(target).add(file)
    }
  }
  return { importers, files }
}

function layer(path) {
  if (path.startsWith("components/ui/")) return "ui"
  if (path.startsWith("components/kit/")) return "kit"
  if (path.startsWith("components/widgets/")) return "widgets"
  if (path.startsWith("hooks/") || path.startsWith("lib/")) return "kit (hooks/lib)"
  if (path.startsWith("components/examples/")) return "examples"
  if (path.startsWith("components/docs/") || path.startsWith("app/(docs)/")) return "docs"
  if (path.startsWith("tests/") || path.startsWith("e2e/")) return "tests"
  if (path.startsWith("app/")) return "screens"
  return "other"
}

/** `app/demo/(ashy)/items/[id]/page.tsx` → `/demo/items/[id]` */
function routeOf(path) {
  if (!/^app\/.*\/?page\.tsx$/.test(path)) return null
  const segments = path
    .split("/")
    .slice(1, -1)
    .filter((s) => !/^\(.*\)$/.test(s))
  return `/${segments.join("/")}`
}

/** docs/KIT_MAP.md: `### Family` headings, each with a `Files:` line of backticked paths. */
function families() {
  const text = readFileSync(join(ROOT, MAP), "utf8")
  const result = new Map()
  let current = null
  for (const line of text.split("\n")) {
    const heading = /^### (.+)$/.exec(line)
    if (heading) current = heading[1].trim()
    if (current && /^Files:/.test(line))
      result.set(
        current,
        [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1])
      )
  }
  return result
}

function familyOf(path, all = families()) {
  for (const [family, files] of all) if (files.includes(path)) return family
  return null
}

function find(query, files) {
  const paths = files.map(rel)
  const exact = paths.filter((p) => p === query)
  if (exact.length) return exact
  const stem = query.replace(/\.(ts|tsx)$/, "")
  const named = paths.filter(
    (p) => !layer(p).startsWith("tests") && p.replace(/\.(ts|tsx)$/, "").endsWith(`/${stem}`)
  )
  // A bare name means the kit's file, then a widget, then the primitive, before an example of it.
  for (const dir of [
    "components/kit/",
    "components/widgets/",
    "components/ui/",
    "hooks/",
    "lib/",
  ]) {
    const own = named.filter((p) => p.startsWith(dir))
    if (own.length) return own
  }
  return named
}

function show(query) {
  const { importers, files } = graph()
  const matches = find(query, files)
  if (matches.length !== 1) {
    console.error(
      matches.length
        ? `"${query}" is ambiguous:\n  ${matches.join("\n  ")}`
        : `No source file matches "${query}".`
    )
    process.exit(1)
  }
  const target = matches[0]
  const all = families()
  const family = familyOf(target, all)

  // Everything that reaches the file through imports, nearest first.
  const reached = new Map([[join(ROOT, target), 0]])
  const queue = [join(ROOT, target)]
  while (queue.length) {
    const file = queue.shift()
    for (const importer of importers.get(file) ?? [])
      if (!reached.has(importer)) {
        reached.set(importer, reached.get(file) + 1)
        queue.push(importer)
      }
  }
  const direct = [...reached].filter(([, d]) => d === 1).map(([f]) => rel(f))
  const transitive = [...reached].filter(([, d]) => d > 0).map(([f]) => rel(f))
  const byLayer = (list) => {
    const groups = new Map()
    for (const path of list.sort()) {
      const key = layer(path)
      groups.set(key, [...(groups.get(key) ?? []), path])
    }
    return groups
  }

  console.log(`${target}`)
  console.log(`  layer:  ${layer(target)}`)
  console.log(`  family: ${family ?? "(none: not a kit or widget component)"}`)
  if (family) {
    const siblings = all.get(family).filter((p) => p !== target)
    console.log(`\nFamily siblings (check each for the same defect):`)
    for (const path of siblings) console.log(`  ${path}`)
  }
  console.log(`\nDirect importers (${direct.length}):`)
  for (const [key, list] of byLayer(direct)) {
    console.log(`  ${key}:`)
    for (const path of list) console.log(`    ${path}`)
  }
  const routes = [...new Set(transitive.map(routeOf).filter(Boolean))].sort()
  console.log(`\nRoutes that render it (${routes.length}):`)
  for (const route of routes) console.log(`  ${route}`)
  const tests = transitive.filter((p) => layer(p) === "tests").sort()
  console.log(`\nTests that load it (${tests.length}):`)
  for (const path of tests) console.log(`  ${path}`)
}

function check() {
  const { importers, files } = graph()
  const all = families()
  const kit = files.map(rel).filter((p) => p.startsWith("components/kit/"))
  const widgets = files
    .map(rel)
    .filter((p) => p.startsWith("components/widgets/") && p.endsWith(".tsx"))
  const tracked = [...kit, ...widgets]
  const listed = [...all.values()].flat()
  const problems = []
  for (const path of tracked) {
    const count = listed.filter((p) => p === path).length
    if (count === 0) problems.push(`${path}: in no family in ${MAP}`)
    if (count > 1) problems.push(`${path}: in ${count} families in ${MAP}`)
  }
  for (const path of listed)
    if (!existsSync(join(ROOT, path))) problems.push(`${path}: listed in ${MAP} but missing`)
  const parked = new Set(all.get("Parked") ?? [])
  for (const path of tracked) {
    const users = [...(importers.get(join(ROOT, path)) ?? [])]
      .map(rel)
      .filter((p) => layer(p) !== "tests")
    if (users.length === 0 && !parked.has(path))
      problems.push(`${path}: nothing imports it (delete it, or list it under "Parked" with a reason)`)
    if (users.length > 0 && parked.has(path))
      problems.push(`${path}: is used again, move it out of "Parked"`)
  }
  if (problems.length) {
    console.error(`Kit map check failed:\n  ${problems.join("\n  ")}`)
    process.exit(1)
  }
  console.log(
    `Kit map is complete: ${kit.length} kit files and ${widgets.length} widget files in ${all.size} families.`
  )
}

const arg = process.argv[2]
if (!arg) {
  console.error("Usage: node scripts/kit-map.mjs <name|path> | --check")
  process.exit(1)
}
if (arg === "--check") check()
else show(arg)
