#!/usr/bin/env node
/**
 * The Ashy palette generator (docs/COLOR.md). Zero dependencies.
 *
 *   node scripts/palette.mjs write    regenerates app/themes.css and
 *                                     lib/palette.generated.ts from the spec
 *   node scripts/palette.mjs check    fails when a rule breaks or the
 *                                     generated files are stale
 *   node scripts/palette.mjs report   prints every colour, for review
 *
 * The spec is scripts/palette/spec.mjs; the rules scripts/palette/rules.mjs.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  LOOKS,
  ON,
  MODES,
  accentMark,
  accentTokens,
  classOf,
  pairing,
  schemeOf,
  statusTokens,
  surfaces,
  tokensOf,
  stack,
  washTokens,
} from "./palette/build.mjs"
import { css, fit, hex } from "./palette/color.mjs"
import { audit } from "./palette/rules.mjs"
import {
  ACCENTS,
  BASES,
  DEFAULT_ACCENT,
  DEFAULT_BASE,
  DEFAULT_LEVEL,
  LEVELS,
  DANGER_HOVER,
  ON_SURFACE,
  FILL_SURFACES,
  CONTROLS,
  STATUS_HUES,
  SURFACES,
} from "./palette/spec.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CSS_FILE = join(ROOT, "app", "themes.css")
const TS_FILE = join(ROOT, "lib", "palette.generated.ts")

/* Status edges and the invalid-field line and ring, as shares of the solid
   (spec "Statuses": these were nine hand-picked opacities). */
const STATUS_EDGE = { light: 25, dark: 35 }
const DANGER_LINE = { light: 100, dark: 100 }
const DANGER_RING = { light: 20, dark: 40 }

const val = (colour) => `${css(colour)}; /* ${hex(colour)} */`

function block(selectors, lines) {
  return `${selectors.join(",\n")} {\n${lines.map((l) => `  ${l}`).join("\n")}\n}\n`
}

const alphaLines = (alphas) =>
  Object.entries(alphas).map(([name, a]) => `${name}: ${(a * 100).toFixed(2)}%;`)

const colourLines = (tokens) =>
  Object.entries(tokens).map(([name, colour]) => `${name}: ${val(colour)}`)

/** Inside the sidebar, and a sidebar drawn elsewhere (a docs sketch). */
const IN_SIDEBAR = ':is([data-slot="sidebar-inner"], [data-sidebar-surface])'
const DUAL = '.light[data-mode="dual"]'
/** Dual's sidebar is night, but not one in a Light or Dark preview inside Dual. */
const NIGHT_SIDEBAR = `${IN_SIDEBAR}:not(${DUAL} :is([data-mode="light"], [data-mode="dark"]) *)`

const setLines = (spot, set) =>
  ON.map((name) =>
    Array.isArray(set[name]) ? `--on-${spot}-${name}: ${val(set[name])}` : `--on-${spot}-${name}: ${(set[name] * 100).toFixed(2)}%;`
  )

/** What every fill of a set of neutrals is laid from: inks and shares, on
 *  cards and on the page (`surfaceBlocks` picks the set). */
function inkLines(cls, s) {
  const { card, page, line, shared } = washTokens(cls, s)
  return [
    ...setLines("card", card),
    // Dark's page takes its cards' set. Said in every block: a Light block's
    // selector has no mode in it, so it matches a Dark root too.
    ...(page === card ? ON.map((name) => `--on-page-${name}: var(--on-card-${name});`) : setLines("page", page)),
    `--line-ink: ${val(line)}`,
    ...alphaLines(shared),
    // Light's fields and lit tab are the card; Dark's are laid from the ink.
    `--pill-ink: var(${cls === "dark" ? "--on-card-wash" : "--card"});`,
    cls === "dark"
      ? "--control: color-mix(in srgb, var(--on-card-wash) var(--control-a), transparent);"
      : "--control: var(--card);",
    // What a lit control is laid on: its own white. Dark's is see-through.
    `--control-ground: ${cls === "dark" ? "transparent" : "var(--card)"};`,
  ]
}

/** The sidebar's tokens. */
function sidebarLines(mode, levelId, baseId) {
  const s = schemeOf(mode, levelId, baseId)
  const r = s.sidebar
  return [
    `--sidebar: ${val(r.fill)}`,
    `--sidebar-foreground: ${val(r.text)}`,
    `--sidebar-muted: ${val(r.muted)}`,
    `--sidebar-accent: ${val(r.item)}`,
    `--sidebar-accent-foreground: ${val(r.itemText)}`,
    // The line where the menu scrolls under its header; the edge to the page.
    `--sidebar-border: ${val(r.night ? s.night.border : s.border)}`,
    `--sidebar-edge: ${r.night ? "transparent;" : val(s.border)}`,
    `--sidebar-ring: ${r.night ? "var(--ring-night)" : "var(--ring)"};`,
  ]
}

/** A base at a level: surfaces, texts, outlines, inks, sidebar. */
function baseBlock(mode, levelId, baseId, selectors) {
  const s = schemeOf(mode, levelId, baseId)
  const lines = [
    ...colourLines(surfaces(mode, levelId, baseId)),
    ...inkLines(mode, s),
    ...sidebarLines(mode, levelId, baseId),
  ]
  // A black shadow on a tinted page is a grey smudge, so Light's takes the base.
  if (mode !== "dark") lines.push(`--shadow-ink: ${val(s.shadow)}`)
  return block(selectors, lines)
}

/** Dual's sidebar: the whole set of neutrals again, around the night colour. */
function nightBlock(levelId, baseId, selectors) {
  const { night, sidebar } = schemeOf("dual", levelId, baseId)
  return block(selectors, [
    ...colourLines({ ...tokensOf(night), "--foreground": sidebar.text, "--muted-foreground": sidebar.muted }),
    ...inkLines("dark", night),
  ])
}

const ROOTS = [":root", ".light", ".dark"]
const FILLED = `:is(${Object.values(FILL_SURFACES).flat().join(", ")})`
const STATUS = Object.keys(STATUS_HUES)

/**
 * Every fill is finished where its inks are set, and only there: `place` is the
 * one way to hand down a surface or an ink, and whatever it names also lays
 * every fill again (the last block). So a fill is always computed from what it
 * stands on, for children, grandchildren, parts laid over a field, status
 * boxes and nested theme roots alike. All of it weighs nothing (`:where`), so
 * the order here decides: from the outermost rule to the most particular one.
 */
function surfaceBlocks() {
  const out = []
  const placed = []
  const rule = (selectors, lines) => out.push(block([selectors].flat().map((x) => `:where(${x})`), lines))
  const place = (selectors, lines) => {
    rule(selectors, lines)
    placed.push(...[selectors].flat())
  }
  const inks = (spot) => ON.map((name) => `--${name}: var(--on-${spot}-${name});`)
  const labels = (spot) =>
    STATUS.flatMap((n) => ["label", "icon"].map((x) => `--${n}-${x}: var(--on-${spot}-${n}-${x});`))

  for (const [token, painters] of Object.entries(SURFACES)) {
    const spot = token === "--background" ? "page" : "card"
    place(`:is(${painters.join(", ")}) > *`, [`--surface: var(${token});`, ...inks(spot), ...labels(spot)])
  }
  // A fill that holds things names its colour as --within: an element cannot
  // read its parent's --muted and lay its own from it under one name. Straight
  // inside another such fill it needs a second name, for the same reason.
  for (const [token, painters] of Object.entries(FILL_SURFACES)) {
    rule(painters.join(", "), [`--within: var(${token});`])
    rule(`${FILLED} > :is(${painters.join(", ")})`, ["--within: inherit;", `--within-2: var(${token});`])
  }
  place(`${FILLED} > *`, ["--surface: var(--within);", ...inks("card")])
  place(`${FILLED} > ${FILLED} > :not(${FILLED})`, ["--surface: var(--within-2);"])
  place(CONTROLS, ["--surface: transparent;", ...inks("card")])
  // In a status box a highlight is one more wash of its own colour. A lit
  // control there goes past the box, which is itself one wash off white.
  for (const n of STATUS)
    place(`.bg-${n}-bg > *`, [
      `--wash: var(--${n}-ink);`,
      `--press-ink: var(--${n}-ink);`,
      ...ON.filter((x) => x.endsWith("-a")).map(
        (x) => `--${x}: var(--${n}-${/selected|control/.test(x) ? "lit-a" : "a"});`
      ),
    ])
  place(IN_SIDEBAR, ["--surface: var(--sidebar);", ...inks("card"), ...labels("card")])
  place(ROOTS, ["--surface: var(--background);", ...inks("page"), ...labels("page")])
  rule(
    placed,
    Object.entries(ON_SURFACE).map(
      ([name, [ink, share, over]]) =>
        `${name}: color-mix(in srgb, var(${ink}) var(${share}), ${over ? `var(${over})` : "transparent"});`
    )
  )
  // What is disabled has no fill: white at half strength looks lit on Dual's page.
  rule(
    ':is(.bg-control, .bg-control-set):is(:disabled, [aria-disabled="true"], [data-disabled]:not([data-disabled="false"]), :has([data-slot="input-group-control"]:disabled))',
    ["--control: transparent;", "--control-readonly: transparent;"]
  )
  return out
}

/** Ash is the text colour of wherever it stands, the night sidebar included. */
const ashLines = (mode) => [
        "--primary: var(--foreground);",
        "--primary-foreground: var(--card);",
        "--primary-knob: var(--card);",
        `--primary-hover: color-mix(in oklab, var(--foreground) ${mode === "light" ? 86 : 88}%, var(--card));`,
        "--ring: var(--muted-foreground);",
      ]

function accentBlock(mode, levelId, accentId, selectors) {
  const t = accentTokens(mode, levelId, accentId)
  const lines = t.neutral
    ? ashLines(mode)
    : [
        `--primary: ${val(t.primary)}`,
        `--primary-foreground: ${val(t.ink)}`,
        `--primary-hover: ${val(t.hover)}`,
        `--ring: ${val(t.ring)}`,
        `--primary-edge: ${val(t.edge)}`,
        `--primary-knob: ${val(t.knob)}`,
      ]
  lines.push(t.neutral ? "--accent-mark: var(--foreground);" : `--accent-mark: ${val(accentMark(accentId))}`)
  if (mode === "light")
    lines.push(
      `--ring-night: ${val(t.neutral ? [0.76, 0, 0] : accentTokens("dark", levelId, accentId).ring)}`
    )
  return block(selectors, lines)
}

/** R22: kit.css never sets a fill, a surface or an ink the generator lays, and
 *  never reads one from a theme root or through a `--color-*` name, which
 *  Tailwind finishes at :root: such a copy is laid for the page and worn
 *  everywhere. */
export function kitErrors(css = readFileSync(join(ROOT, "app", "kit.css"), "utf8")) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const laid = [...Object.keys(ON_SURFACE), "--surface", ...ON.map((n) => `--${n}`)]
  const errors = laid
    .filter((name) => new RegExp(`(^|[;{\\s])${name}\\s*:`).test(code))
    .map((name) => `R22 app/kit.css: ${name} is generated (spec ON_SURFACE), not set here`)
  const outside = code.replace(/@theme inline \{[^}]*\}/g, "")
  for (const [, name] of outside.matchAll(/var\((--color-[\w-]+)/g))
    errors.push(`R22 app/kit.css: var(${name}) is finished at :root; use the token or @apply`)
  for (const [, selector, body] of outside.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (/(^|[\s,;])(:root|\.light|\.dark)\s*(,|$)/.test(selector.trim()))
      for (const [, own, value] of body.matchAll(/(--[\w-]+)\s*:([^;]+);/g))
        // --surface-line is laid on the card, wherever it is read.
        for (const name of laid.filter((x) => x !== "--surface-line"))
          if (value.includes(`var(${name})`)) errors.push(`R22 app/kit.css: ${own} reads ${name} at a theme root`)
  return errors
}

/** The names that only repeat another token. */
function aliasBlock(selectors) {
  return block(selectors, [
    ...["card", "popover", "secondary", "accent"].map((x) => `--${x}-foreground: var(--foreground);`),
    "--chart-value: var(--chart-1);",
  ])
}

export function renderCss() {
  const out = []
  out.push(`/*
 * GENERATED by scripts/palette.mjs from scripts/palette/spec.mjs.
 * Do not edit by hand: change the spec, run \`npm run palette\`.
 * The rules every value here passes are in docs/COLOR.md.
 *
 * On <html> (and on any preview container):
 *   data-mode      mode: light, dual (both with the .light class), dark (.dark)
 *   data-gray      base: ${BASES.map((b) => b.id).join(", ")}
 *   data-theme     accent: ${ACCENTS.map((a) => a.id).join(", ")}
 *   data-contrast  level: ${LEVELS.map((l) => l.id).join(", ")}
 * ${DEFAULT_BASE} / ${DEFAULT_ACCENT} / ${DEFAULT_LEVEL} also apply to :root and .light / .dark alone.
 * A container that sets one axis must set all of them.
 */

:root {
  --radius: 0.625rem;
}
`)
  for (const mode of MODES) {
    out.push(`/* ── ${mode}: surfaces, texts, outlines, highlights and sidebar of a base ── */`)
    out.push(baseBlock(mode, DEFAULT_LEVEL, DEFAULT_BASE, mode === "light" ? [":root", ".light"] : [".dark"]))
    for (const lv of LEVELS)
      for (const b of BASES)
        out.push(
          baseBlock(mode, lv.id, b.id, [`${mode === "dark" ? ".dark" : ""}[data-gray="${b.id}"][data-contrast="${lv.id}"]`])
        )
  }
  out.push("/* ── dual: Light with a coloured page and the base's night sidebar ── */")
  for (const lv of LEVELS)
    for (const b of BASES) {
      const dual = `.light[data-mode="dual"][data-gray="${b.id}"][data-contrast="${lv.id}"]`
      const s = schemeOf("dual", lv.id, b.id)
      out.push(
        block([dual], [
          ...colourLines({ "--background": s.page }),
          ...setLines("page", washTokens("light", s).page),
          ...sidebarLines("dual", lv.id, b.id),
        ])
      )
      out.push(nightBlock(lv.id, b.id, [`${dual} ${NIGHT_SIDEBAR}`]))
    }
  out.push(`/* ── Statuses: generated per mode, the same for every base, level and
   accent (spec "Statuses"). --destructive is the danger solid. */`)
  for (const mode of MODES) {
    const t = statusTokens(mode)
    const lines = []
    for (const [name, x] of Object.entries(t)) {
      const solid = val(x.solid).replace(/;.*$/, "")
      const pigment = val(x.pigment).replace(/;.*$/, "")
      if (name === "danger") lines.push(`--destructive: ${val(x.solid)}`)
      else lines.push(`--${name}: ${val(x.solid)}`)
      lines.push(`--${name}-fg: ${val(x.text)}`)
      // The word on its own, on a card and on the page.
      lines.push(`--on-card-${name}-label: ${val(x.label)}`, `--on-page-${name}-label: ${val(x.pageLabel)}`)
      lines.push(`--on-card-${name}-icon: ${val(x.icon)}`, `--on-page-${name}-icon: ${val(x.pageIcon)}`)
      // The wash: this ink at this share over the surface (spec ON_SURFACE).
      lines.push(`--${name}-ink: ${val(x.pigment)}`)
      lines.push(`--${name}-a: ${(x.alpha * 100).toFixed(1)}%;`)
      lines.push(`--${name}-lit-a: ${((mode === "light" ? stack(x.alpha, x.alpha) : x.alpha) * 100).toFixed(1)}%;`)
      lines.push(`--chart-${name}: ${val(x.line)}`)
      // The soft border of a status surface (badge, alert, toast, outline).
      lines.push(`--${name}-edge: oklch(from ${pigment} l c h / ${STATUS_EDGE[mode]}%);`)
      if (name === "danger") {
        // Invalid fields: the border, the focus ring, and the hovered wash.
        lines.push(`--danger: ${val(x.solid)}`)
        lines.push(`--danger-line: oklch(from ${solid} l c h / ${DANGER_LINE[mode]}%);`)
        lines.push(`--danger-ring: oklch(from ${solid} l c h / ${DANGER_RING[mode]}%);`)
        lines.push(`--danger-hover-a: ${(x.alpha * 100 * DANGER_HOVER).toFixed(1)}%;`)
      }
    }
    out.push(
      block(
        mode === "light" ? [":root", ".light"] : [".dark", `${DUAL} ${NIGHT_SIDEBAR}`],
        lines
      )
    )
  }
  out.push(
    block(
      ['.light[data-mode="dual"]'],
      Object.entries(statusTokens("light")).flatMap(([name, x]) => [
        `--on-page-${name}-label: ${val(x.dualLabel)}`,
        `--on-page-${name}-icon: ${val(x.dualIcon)}`,
      ])
    )
  )
  out.push("/* ── Aliases ── */")
  out.push(aliasBlock([":root", ".light", ".dark"]))
  for (const mode of MODES) {
    out.push(`/* ── Accents, ${mode} ── */`)
    out.push(
      accentBlock(
        mode,
        DEFAULT_LEVEL,
        DEFAULT_ACCENT,
        mode === "light" ? [":root", ".light"] : [".dark"]
      )
    )
    for (const lv of LEVELS)
      for (const a of ACCENTS) {
        const sel = `[data-theme="${a.id}"][data-contrast="${lv.id}"]`
        out.push(
          accentBlock(mode, lv.id, a.id, [mode === "light" ? sel : `.dark${sel}`])
        )
      }
  }
  out.push("/* ── Accents in the night sidebar ── */")
  out.push(block([`${DUAL} ${NIGHT_SIDEBAR}`], ["--ring: var(--ring-night);", "--primary-edge: var(--ring-night);", "--sidebar-primary: var(--primary);", "--sidebar-primary-foreground: var(--primary-foreground);", "color-scheme: dark;"]))
  out.push(block([`${DUAL}[data-theme="ash"] ${NIGHT_SIDEBAR}`], ashLines("dark").filter((l) => !l.startsWith("--ring"))))
  out.push("/* ── Surfaces: what a fill stands on ── */")
  out.push(...surfaceBlocks())
  out.push(`/* Sidebar accent tokens mirror the active accent on every themed container. */
:where(:root),
:where([data-theme]) {
  --sidebar-primary: var(--primary);
  --sidebar-primary-foreground: var(--primary-foreground);
}
`)
  return out.join("\n")
}

export function renderTs() {
  const swatch = (mode, lv, a) => {
    if (a.neutral) {
      const n = schemeOf(mode, lv.id, "graphite")
      return { fill: css(n.text), ink: css(n.card) }
    }
    // The switcher shows the accent's fill.
    const t = accentTokens(mode, lv.id, a.id)
    return { fill: css(accentMark(a.id)), ink: css(t.ink) }
  }
  const perLevel = (fn) =>
    Object.fromEntries(MODES.map((m) => [m, Object.fromEntries(LEVELS.map((lv) => [lv.id, fn(m, lv)]))]))
  const accents = ACCENTS.map((a) => ({
    id: a.id,
    label: a.label,
    description: a.description,
    swatch: perLevel((m, lv) => swatch(m, lv, a)),
  }))
  const bases = BASES.map((b) => ({
    id: b.id,
    label: b.label,
    description: b.description,
    // Far stronger than the real tint: at a swatch's size that reads as grey.
    swatch: perLevel(() => ({
      fill: css(fit([0.72, b.hue === null ? 0 : 0.096, b.hue ?? 0])),
      ink: css([0.2, 0, 0]),
    })),
  }))
  const levels = LEVELS.map((l) => ({ id: l.id, label: l.label, description: l.description }))
  const j = (x) => JSON.stringify(x, null, 2)
  return `/*
 * GENERATED by scripts/palette.mjs from scripts/palette/spec.mjs.
 * Do not edit by hand: change the spec, run \`npm run palette\`.
 */

export const ACCENT_IDS = ${j(ACCENTS.map((a) => a.id))} as const
export const BASE_IDS = ${j(BASES.map((b) => b.id))} as const
export const LEVEL_IDS = ${j(LEVELS.map((l) => l.id))} as const

export const DEFAULT_ACCENT = ${j(DEFAULT_ACCENT)} as const
export const DEFAULT_BASE = ${j(DEFAULT_BASE)} as const
export const DEFAULT_LEVEL = ${j(DEFAULT_LEVEL)} as const

export const ACCENT_DATA = ${j(accents)} as const

export const BASE_DATA = ${j(bases)} as const

export const LEVEL_DATA = ${j(levels)} as const

/** How well each accent goes with each base: docs/COLOR.md, "Bases x accents". */
export const PAIRING = ${j(pairing())} as const
`
}

function report() {
  for (const mode of LOOKS)
    for (const lv of LEVELS) {
      console.log(`\n${mode} / ${lv.id}`)
      for (const b of BASES)
        console.log(
          `  ${b.id.padEnd(9)} ${Object.entries(surfaces(mode, lv.id, b.id)).map(([name, x]) => `${name.slice(2)} ${hex(x)}`).join("  ")}`
        )
      for (const a of ACCENTS) {
        const t = accentTokens(classOf(mode), lv.id, a.id)
        if (!t.neutral)
          console.log(`  ${a.id.padEnd(9)} fill ${hex(t.primary)} ink ${hex(t.ink)} hover ${hex(t.hover)} ring ${hex(t.ring)}`)
      }
    }
}

const command = process.argv[2] ?? "check"
const errors = [...audit(), ...kitErrors()]
if (command === "report") {
  report()
} else if (command === "write") {
  if (errors.length) {
    console.error(`Palette breaks ${errors.length} rule(s); nothing written:\n${errors.join("\n")}`)
    process.exit(1)
  }
  writeFileSync(CSS_FILE, renderCss())
  writeFileSync(TS_FILE, renderTs())
  console.log("Wrote app/themes.css and lib/palette.generated.ts.")
} else if (command === "check") {
  const stale = [
    [CSS_FILE, renderCss()],
    [TS_FILE, renderTs()],
  ]
    .filter(([file, text]) => {
      try {
        return readFileSync(file, "utf8") !== text
      } catch {
        return true
      }
    })
    .map(([file]) => file.slice(ROOT.length + 1))
  if (errors.length) console.error(`Palette breaks ${errors.length} rule(s):\n${errors.join("\n")}`)
  if (stale.length) console.error(`Stale (run npm run palette): ${stale.join(", ")}`)
  if (errors.length || stale.length) process.exit(1)
  console.log(
    `Palette OK: ${BASES.length} bases x ${ACCENTS.length} accents x ${LEVELS.length} levels x 3 modes pass every rule.`
  )
} else {
  console.error(`Unknown command ${command}: use write, check or report.`)
  process.exit(1)
}
