#!/usr/bin/env node
/**
 * Zero-dependency CLI for Ashy kit versioning, manifest hashing,
 * drift detection, and free GitHub Releases update checking.
 *
 * Usage:
 *   node scripts/ashy.mjs manifest
 *   node scripts/ashy.mjs verify
 *   node scripts/ashy.mjs check [--repo noblephox/ashy] [--offline]
 *   node scripts/ashy.mjs diff [git-ref]
 *   node scripts/ashy.mjs init-downstream
 */

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const DEFAULT_REPO = "noblephox/ashy"
export const MANIFEST_FILE = "ashy.manifest.json"
export const DOWNSTREAM_VERSION_FILE = ".ashy-version.json"

/**
 * Project-customizable files that ship with Ashy as starting templates.
 * Downstream projects intentionally edit these, so they are NOT strictly
 * hashed as immutable kit files.
 */
export const CUSTOMIZABLE_FILES = [
  "lib/ashy-meta.ts",
  "kit.config.ts",
  "app/ashy.css",
]

const CUSTOMIZABLE_SET = new Set(CUSTOMIZABLE_FILES)

/**
 * Kit-owned directories walked recursively. Every file inside (except
 * CUSTOMIZABLE_FILES and dotfiles like .DS_Store) is part of the Ashy kit.
 */
export const KIT_DIRECTORIES = [
  "components/kit",
  "components/ui",
  "components/widgets",
  "hooks",
  "lib",
  ".agents/skills/ashy",
  ".agents/skills/ashy-color",
  "components/studio",
  "scripts/palette",
]

/**
 * Individual kit-owned files outside KIT_DIRECTORIES.
 */
export const KIT_FILES = [
  "components/theme-provider.tsx",
  "app/kit.css",
  "app/themes.css",
  "app/globals.css",
  "app/layout.tsx",
  "app/healthz/route.ts",
  "app/api/[...path]/route.ts",
  "proxy.ts",
  "eslint.config.mjs",
  "next.config.ts",
  "components.json",
  "docs/DESIGN_GUIDELINES.md",
  "docs/THEMES.md",
  "docs/COLOR.md",
  "docs/BUILDING_WITH_ASHY.md",
  "docs/AGENT_SETUP.md",
  "docs/KIT_MAP.md",
  "IMPROVE.md",
  "scripts/ashy.mjs",
  "scripts/kit-map.mjs",
  "scripts/studio.mjs",
  "scripts/palette.mjs",
  "app/studio/layout.tsx",
]

function toPosix(relPath) {
  return relPath.split(path.sep).join("/")
}

function walkDir(rootDir, relDir, out) {
  const fullDir = path.join(rootDir, relDir)
  if (!existsSync(fullDir)) return
  const entries = readdirSync(fullDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  )
  for (const entry of entries) {
    if (entry.name === ".DS_Store" || entry.name === "node_modules") continue
    const rel = toPosix(path.join(relDir, entry.name))
    if (entry.isDirectory()) {
      walkDir(rootDir, rel, out)
    } else if (entry.isFile()) {
      if (!CUSTOMIZABLE_SET.has(rel)) {
        out.push(rel)
      }
    }
  }
}

/**
 * Collect sorted POSIX relative paths of all kit-owned files under `rootDir`.
 */
export function collectKitFiles(rootDir) {
  const files = new Set()
  for (const dir of KIT_DIRECTORIES) {
    const bucket = []
    walkDir(rootDir, dir, bucket)
    for (const rel of bucket) files.add(rel)
  }
  for (const rel of KIT_FILES) {
    const full = path.join(rootDir, rel)
    if (existsSync(full) && statSync(full).isFile() && !CUSTOMIZABLE_SET.has(rel)) {
      files.add(rel)
    }
  }
  return [...files].sort((a, b) => a.localeCompare(b))
}

export function hashFile(absPath) {
  const buf = readFileSync(absPath)
  return createHash("sha256").update(buf).digest("hex")
}

export function readPackageVersion(rootDir) {
  const pkgPath = path.join(rootDir, "package.json")
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
  if (typeof pkg.version !== "string" || !pkg.version.trim()) {
    throw new Error(`package.json at ${pkgPath} has no valid "version"`)
  }
  return pkg.version.trim()
}

/**
 * Build a deterministic Ashy manifest object for `rootDir`.
 */
export function buildManifest(rootDir, options = {}) {
  const version = options.version ?? readPackageVersion(rootDir)
  const repo = options.repo ?? DEFAULT_REPO
  const relFiles = collectKitFiles(rootDir)
  const files = {}
  for (const rel of relFiles) {
    files[rel] = hashFile(path.join(rootDir, rel))
  }
  return {
    schemaVersion: 1,
    name: "ashy",
    version,
    repo,
    customizable: [...CUSTOMIZABLE_FILES],
    files,
  }
}

/**
 * Compare a recorded manifest against the live files in `rootDir`.
 */
export function diffAgainstManifest(rootDir, manifest) {
  const recorded = manifest?.files ?? {}
  const recordedKeys = new Set(Object.keys(recorded))
  const currentKeys = new Set(collectKitFiles(rootDir))

  const modified = []
  const missing = []
  const added = []

  for (const rel of [...recordedKeys].sort()) {
    const abs = path.join(rootDir, rel)
    if (!existsSync(abs)) {
      missing.push(rel)
      continue
    }
    const actual = hashFile(abs)
    if (actual !== recorded[rel]) {
      modified.push(rel)
    }
  }

  for (const rel of [...currentKeys].sort()) {
    if (!recordedKeys.has(rel)) {
      added.push(rel)
    }
  }

  return {
    modified,
    missing,
    added,
    clean: modified.length === 0 && missing.length === 0 && added.length === 0,
  }
}

/**
 * Verify that `ashy.manifest.json` in `rootDir` matches `package.json`
 * and every kit-owned file on disk.
 */
export function verifyManifest(rootDir, manifestPath = path.join(rootDir, MANIFEST_FILE)) {
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      versionMatch: false,
      expectedVersion: readPackageVersion(rootDir),
      manifestVersion: null,
      diff: { modified: [], missing: [MANIFEST_FILE], added: [], clean: false },
    }
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  const expectedVersion = readPackageVersion(rootDir)
  const versionMatch = manifest.version === expectedVersion
  const diff = diffAgainstManifest(rootDir, manifest)
  return {
    ok: versionMatch && diff.clean,
    versionMatch,
    expectedVersion,
    manifestVersion: manifest.version ?? null,
    diff,
  }
}

/**
 * Parse SemVer strings like "1.2.3" or "v1.2.3" into [major, minor, patch].
 */
export function parseSemver(raw) {
  if (typeof raw !== "string") return null
  const match = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * Return -1 if a < b, 0 if a === b, 1 if a > b, or null if either is unparseable.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

function queryLatestGitHubRelease(repo) {
  try {
    const out = execFileSync(
      "gh",
      ["release", "view", "--repo", repo, "--json", "tagName,url,publishedAt"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
    const parsed = JSON.parse(out)
    if (parsed && typeof parsed.tagName === "string") {
      return {
        source: "gh",
        tag: parsed.tagName,
        url: parsed.url ?? `https://github.com/${repo}/releases/tag/${parsed.tagName}`,
        publishedAt: parsed.publishedAt ?? null,
      }
    }
  } catch {
    // Fall through to git ls-remote
  }

  try {
    const out = execFileSync(
      "git",
      ["ls-remote", "--tags", "--refs", `https://github.com/${repo}.git`, "v*"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
    const tags = out
      .split("\n")
      .map((line) => line.split("\t")[1]?.replace(/^refs\/tags\//, ""))
      .filter((t) => t && parseSemver(t) !== null)
      .sort((a, b) => compareSemver(b, a) ?? 0)
    if (tags.length > 0) {
      return {
        source: "git",
        tag: tags[0],
        url: `https://github.com/${repo}/releases/tag/${tags[0]}`,
        publishedAt: null,
      }
    }
  } catch {
    // Offline or private repo without auth
  }

  return null
}

function loadTrackingManifest(rootDir) {
  const downstream = path.join(rootDir, DOWNSTREAM_VERSION_FILE)
  if (existsSync(downstream)) {
    return {
      path: DOWNSTREAM_VERSION_FILE,
      isDownstream: true,
      manifest: JSON.parse(readFileSync(downstream, "utf8")),
    }
  }
  const upstream = path.join(rootDir, MANIFEST_FILE)
  if (existsSync(upstream)) {
    return {
      path: MANIFEST_FILE,
      isDownstream: false,
      manifest: JSON.parse(readFileSync(upstream, "utf8")),
    }
  }
  return null
}

function printDiffSummary(diff) {
  if (diff.modified.length > 0) {
    console.log("  Modified kit files:")
    for (const f of diff.modified) console.log(`    M ${f}`)
  }
  if (diff.missing.length > 0) {
    console.log("  Missing kit files:")
    for (const f of diff.missing) console.log(`    D ${f}`)
  }
  if (diff.added.length > 0) {
    console.log("  Untracked kit files (not in manifest):")
    for (const f of diff.added) console.log(`    A ${f}`)
  }
}

function main(argv) {
  const rootDir = process.cwd()
  const [command, ...rest] = argv

  if (!command || command === "-h" || command === "--help") {
    console.log(
      [
        "ashy — kit versioning and drift CLI",
        "",
        "Commands:",
        "  manifest           Recompute ashy.manifest.json from kit-owned files",
        "  verify             Verify ashy.manifest.json matches package.json & files",
        "  check [--offline]  Check local kit drift and latest GitHub Release",
        "  diff [git-ref]     Show kit drift vs manifest, or git diff vs <git-ref>",
        "  init-downstream    Create .ashy-version.json from ashy.manifest.json",
      ].join("\n")
    )
    return 0
  }

  if (command === "manifest") {
    const manifest = buildManifest(rootDir)
    const outPath = path.join(rootDir, MANIFEST_FILE)
    writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n", "utf8")
    console.log(
      `Wrote ${MANIFEST_FILE} (v${manifest.version}, ${Object.keys(manifest.files).length} kit files).`
    )
    return 0
  }

  if (command === "verify") {
    const result = verifyManifest(rootDir)
    if (result.ok) {
      console.log(
        `ashy.manifest.json is valid (v${result.manifestVersion}).`
      )
      return 0
    }
    console.error("ashy.manifest.json verification failed:")
    if (!result.versionMatch) {
      console.error(
        `  Version mismatch: package.json=${result.expectedVersion}, manifest=${result.manifestVersion ?? "missing"}`
      )
    }
    printDiffSummary(result.diff)
    console.error("Run `npm run ashy:manifest` to update ashy.manifest.json.")
    return 1
  }

  if (command === "init-downstream") {
    const src = path.join(rootDir, MANIFEST_FILE)
    if (!existsSync(src)) {
      console.error(`Missing ${MANIFEST_FILE}. Run from an Ashy template repo.`)
      return 1
    }
    const manifest = JSON.parse(readFileSync(src, "utf8"))
    const dest = path.join(rootDir, DOWNSTREAM_VERSION_FILE)
    writeFileSync(dest, JSON.stringify(manifest, null, 2) + "\n", "utf8")
    console.log(
      `Created ${DOWNSTREAM_VERSION_FILE} pinned to Ashy v${manifest.version}.`
    )
    return 0
  }

  if (command === "check") {
    const offline = rest.includes("--offline")
    const repoIdx = rest.indexOf("--repo")
    const loaded = loadTrackingManifest(rootDir)
    if (!loaded) {
      console.error(
        `No ${DOWNSTREAM_VERSION_FILE} or ${MANIFEST_FILE} found. Run \`npm run ashy:manifest\` or \`node scripts/ashy.mjs init-downstream\`.`
      )
      return 1
    }
    const repo =
      repoIdx !== -1 && rest[repoIdx + 1]
        ? rest[repoIdx + 1]
        : loaded.manifest.repo || DEFAULT_REPO
    const localVersion = loaded.manifest.version
    const diff = diffAgainstManifest(rootDir, loaded.manifest)

    console.log(
      `Tracking file: ${loaded.path} (${loaded.isDownstream ? "downstream project" : "ashy kit repo"})`
    )
    console.log(`Local Ashy version: v${localVersion}`)

    if (diff.clean) {
      console.log("Local kit integrity: clean (0 drifted files).")
    } else {
      console.log("Local kit integrity: drift detected.")
      printDiffSummary(diff)
    }

    if (offline) {
      console.log("Remote release check: skipped (--offline).")
      return 0
    }

    const latest = queryLatestGitHubRelease(repo)
    if (!latest) {
      console.log(
        `Remote release check (${repo}): unavailable (no published GitHub release yet, offline, or gh not authenticated).`
      )
      return 0
    }

    const cmp = compareSemver(localVersion, latest.tag)
    if (cmp === -1) {
      console.log(
        `Update available: v${localVersion} -> ${latest.tag} (${latest.url})`
      )
      console.log(
        `Run \`git fetch ashy --tags && npm run ashy:diff -- ashy/${latest.tag}\` to review changes.`
      )
    } else if (cmp === 0) {
      console.log(`Remote release (${repo}): up to date (${latest.tag}).`)
    } else {
      console.log(
        `Remote release (${repo}): local v${localVersion} is ahead of latest published ${latest.tag}.`
      )
    }
    return 0
  }

  if (command === "diff") {
    const ref = rest[0]
    if (ref) {
      const paths = [...KIT_DIRECTORIES, ...KIT_FILES].filter((p) =>
        existsSync(path.join(rootDir, p))
      )
      try {
        const out = execFileSync("git", ["diff", "--stat", ref, "--", ...paths], {
          cwd: rootDir,
          encoding: "utf8",
        })
        console.log(out.trim() || `No kit differences against ${ref}.`)
        return 0
      } catch (err) {
        console.error(
          `git diff failed for ref "${ref}": ${err instanceof Error ? err.message : String(err)}`
        )
        return 1
      }
    }

    const loaded = loadTrackingManifest(rootDir)
    if (!loaded) {
      console.error(`No ${DOWNSTREAM_VERSION_FILE} or ${MANIFEST_FILE} found.`)
      return 1
    }
    const diff = diffAgainstManifest(rootDir, loaded.manifest)
    if (diff.clean) {
      console.log(`All kit files match ${loaded.path} (v${loaded.manifest.version}).`)
      return 0
    }
    console.log(`Kit drift relative to ${loaded.path} (v${loaded.manifest.version}):`)
    printDiffSummary(diff)
    return 0
  }

  console.error(`Unknown command: ${command}`)
  return 1
}

const isMain =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])

if (isMain) {
  process.exit(main(process.argv.slice(2)))
}
