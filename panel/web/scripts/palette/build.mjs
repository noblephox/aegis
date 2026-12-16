/**
 * Turns scripts/palette/spec.mjs into colours: the surfaces of a base, an
 * accent and a level in a mode (scripts/palette/engine.mjs), the accent's own
 * tokens and the statuses.
 */
import {
  contrast,
  hueGap,
  distance,
  fit,
  maxChroma,
  overlay,
} from "./color.mjs"
import {
  ACCENTS,
  BASES,
  LEVELS,
  STATUS_HUES,
  STATUS_STEP,
  STATUS_TEXT,
  STATUS_WASH,
  CONTROL_REST,
  STATUS_LINE_STEP,
  ACCENT_STEP,
  ACCENT_HOVER_STEP,
  PAIRING_ANGLES,
  ON_SURFACE,
  STATUS_LABEL,
  STILL_ON_PAGE,
  STATUS_TEXT_STEP,
  DANGER_HOVER,
} from "./spec.mjs"
import { LOOKS, classOf, pageWashOf, scheme, washOf } from "./engine.mjs"
import { TAILWIND, TAILWIND_STEPS } from "./tailwind.mjs"

/** The two mode classes: accents, charts and statuses have one set in each. */
export const MODES = ["light", "dark"]

export const level = (id) => LEVELS.find((l) => l.id === id)
export const base = (id) => BASES.find((b) => b.id === id)
export const accent = (id) => ACCENTS.find((a) => a.id === id)

/** The engine's colours for a base of the spec, or for any hue. */
export const schemeOf = (mode, levelId, baseId) =>
  scheme(mode, levelId, typeof baseId === "string" ? base(baseId).hue : baseId)

/**
 * The surfaces, texts, outlines and highlights app/themes.css sets for a
 * base at a level, in a mode.
 */
export function surfaces(mode, levelId, baseId) {
  return tokensOf(schemeOf(mode, levelId, baseId))
}

/** The same for any set of neutrals: a mode's, or the night sidebar's. */
export function tokensOf(s) {
  return {
    "--background": s.page,
    "--card": s.card,
    "--popover": s.popover,
    "--foreground": s.text,
    "--muted-foreground": s.muted,
    "--placeholder": s.placeholder,
    "--input": s.control,
    "--box-line": s.box,
    "--box-line-hover": s.boxHover,
    "--switch-track": s.off,
    "--switch-track-hover": s.offHover,
    "--control-set-line": s.set,
    ...Object.fromEntries(s.chart.map((colour, i) => [`--chart-${i + 1}`, colour])),
    ...Object.fromEntries(s.heat.map((colour, i) => [`--heat-${i + 1}`, colour])),
  }
}

/** The looks of a mode class: Light's are Light and Dual. */
const looksOf = (cls) => LOOKS.filter((look) => classOf(look) === cls)

const lit = new Map()
/** Every surface of every base, plain and with each highlight on it: what a
 *  focus ring or an accent's edge can be seen against. */
export function litSurfaces(mode, levelId) {
  const key = `${mode}/${levelId}`
  if (!lit.has(key))
    lit.set(
      key,
      looksOf(mode).flatMap((look) => BASES.map((b) => schemeOf(look, levelId, b.id))).flatMap((s) => {
        return Object.values(surfacesOf(mode, s)).flatMap((x) => [
          x,
          ...["--state-hover", "--state-selected", "--label"].map((n) => standsAs(n, mode, s, x)),
        ])
      })
    )
  return lit.get(key)
}

/** The named colours of a mode class at a level, over every base. */
const surfacesUnder = (mode, levelId, names, looks = looksOf(mode)) =>
  looks.flatMap((look) =>
    BASES.flatMap((b) => {
      const s = schemeOf(look, levelId, b.id)
      return names.map((name) => s[name])
    })
  )

const WHITE = (h) => [0.99, 0.004, h]
const DARK_INK = (h) => [0.15, 0.02, h]

const clears = (min, against) => (colour) =>
  against.every((bg) => contrast(colour, bg) >= min)



/** A colour at lightness l and chroma c, fitted to sRGB. */
const at = (a, l, c) => fit([l, Math.min(c, maxChroma(l, a.hue)), a.hue])

/** A Tailwind hue at any step 50-950: between its two nearest steps. */
function tailwindAt(scale, step) {
  const s = Math.min(950, Math.max(50, step))
  let i = 0
  while (i < TAILWIND_STEPS.length - 2 && TAILWIND_STEPS[i + 1] <= s) i++
  const [lo, hi] = [TAILWIND_STEPS[i], TAILWIND_STEPS[i + 1]]
  const t = (s - lo) / (hi - lo)
  const [a, b] = [scale[lo], scale[hi]]
  const dh = ((b[2] - a[2] + 540) % 360) - 180
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] + dh * t + 360) % 360]
}

const fwd = (from, to) => (((to - from) % 360) + 360) % 360
const curves = new Map()

/**
 * The accent curve at a step: Tailwind's 17 hues at that step, sorted by
 * hue, each with the step ACCENT_HOVER_STEP darker (Light hover) and lighter
 * (Dark hover).
 */
function anchorsAt(step) {
  if (!curves.has(step))
    curves.set(
      step,
      Object.values(TAILWIND)
        .map((s) => ({
          fill: tailwindAt(s, step),
          hover: {
            light: tailwindAt(s, step + ACCENT_HOVER_STEP),
            dark: tailwindAt(s, step - ACCENT_HOVER_STEP),
          },
        }))
        .sort((a, b) => a.fill[2] - b.fill[2])
    )
  return curves.get(step)
}

/**
 * Lightness and chroma at a degree on the curve, and each mode's hover
 * offset: interpolated between the two Tailwind hues either side.
 */
export function onCurve(deg, step = ACCENT_STEP) {
  const anchors = anchorsAt(step)
  let i = anchors.length - 1
  for (let k = 0; k < anchors.length; k++)
    if (fwd(anchors[k].fill[2], deg) < fwd(anchors[i].fill[2], deg)) i = k
  const a = anchors[i]
  const b = anchors[(i + 1) % anchors.length]
  const t = fwd(a.fill[2], deg) / (fwd(a.fill[2], b.fill[2]) || 1)
  const mix = (x, y) => x + (y - x) * t
  const off = (m) => ({
    l: mix(a.hover[m][0] - a.fill[0], b.hover[m][0] - b.fill[0]),
    c: mix(a.hover[m][1] - a.fill[1], b.hover[m][1] - b.fill[1]),
  })
  return {
    l: mix(a.fill[0], b.fill[0]),
    c: mix(a.fill[1], b.fill[1]),
    hover: { light: off("light"), dark: off("dark") },
  }
}

/** An accent's mark (swatches, dots): its fill, the same in both modes. */
export function accentMark(accentId) {
  const a = accent(accentId)
  const k = onCurve(a.hue)
  return fit([k.l, k.c, a.hue])
}

/**
 * An accent's button fill, hover and ink in a mode (R16): the fill is its
 * degree on the curve (the same in both modes); the text near-white where
 * it clears 4.5:1, else near-black; the hover the curve's next step (darker
 * in Light, lighter in Dark) where the text still clears 4.5:1 on it, else
 * the fill moved 0.04 lightness away from the text.
 */
export function accentFill(mode, accentId) {
  const a = accent(accentId)
  const k = onCurve(a.hue)
  const primary = fit([k.l, k.c, a.hue])
  const white = WHITE(a.hue)
  const ink = contrast(primary, white) >= 4.5 ? white : DARK_INK(a.hue)
  const next = fit([k.l + k.hover[mode].l, k.c + k.hover[mode].c, a.hue])
  const hover =
    contrast(next, ink) >= 4.5
      ? next
      : at(a, primary[0] + (ink[0] < 0.5 ? 0.04 : -0.04), primary[1])
  return { primary, hover, ink }
}

const accentCache = new Map()

/** `fill` ({primary, ink, hover?}) replaces the scale's fill: studio trials. */
export function accentTokens(mode, levelId, accentId, fill) {
  const key = !fill && typeof accentId === "string" ? `${mode}/${levelId}/${accentId}` : null
  if (key && accentCache.has(key)) return accentCache.get(key)
  // An object ({ id, hue }) is a trial accent outside the spec: studio only.
  const a = typeof accentId === "object" ? accentId : accent(accentId)
  const across = litSurfaces(mode, levelId)
  const ringTarget = mode === "light" ? 0.605 : 0.74
  const ringDir = mode === "light" ? 0.2 : 0.95

  if (a.neutral) {
    const res = { neutral: true }
    if (key) accentCache.set(key, res)
    return res
  }

  const given = fill ?? accentFill(mode, accentId)
  const { primary, ink } = given
  const hover =
    given.hover ??
    at(a, primary[0] + (ink[0] < 0.5 ? 0.04 : -0.04), primary[1])

  // The ring: the accent at a text-like lightness, 3:1 on every surface,
  // as saturated as that lightness allows.
  let ring = null
  const step = ringDir > ringTarget ? 0.002 : -0.002
  for (let l = ringTarget; step > 0 ? l <= ringDir : l >= ringDir; l += step) {
    // Light: its full colour, so a yellow's ring is amber, not brown.
    const col = fit([l, mode === "light" ? Math.min(Math.max(primary[1], 0.17), maxChroma(l, a.hue)) : Math.min(0.2, maxChroma(l, a.hue) * 0.9), a.hue])
    if (clears(3.01, across)(col)) {
      ring = col
      break
    }
  }
  if (!ring) throw new Error(`${accentId} ${mode} ${levelId}: no ring clears 3:1`)

  // The edge: the fill itself, unless the fill is too close to a surface
  // an accent control sits on (a bright yellow on white); then the hue
  // darkened until it is 3:1 on all of them.
  const under = edgeSurfaces(mode, levelId)
  let edge = primary
  // Away from the surfaces: darker in Light, lighter in Dark.
  const away = mode === "light" ? -0.002 : 0.002
  if (!clears(3, under)(primary))
    for (let l = primary[0]; l >= 0.2 && l <= 0.98; l += away) {
      const col = fit([l, Math.min(primary[1], maxChroma(l, a.hue)), a.hue])
      if (clears(3, under)(col)) {
        edge = col
        break
      }
    }

  // The knob: what sits on the fill as a mark, not text (switch thumb, radio
  // dot): the accent's own hue made deep, 3:1 off the fill and its hover.
  let knob = null
  for (let l = 0.42; l >= 0.15; l -= 0.005) {
    const col = fit([l, Math.min(0.1, maxChroma(l, a.hue)), a.hue])
    if (contrast(col, primary) >= 3 && contrast(col, hover) >= 3) {
      knob = col
      break
    }
  }
  if (!knob) throw new Error(`${a.id} ${mode}: no knob clears 3:1`)

  const res = { primary, ink, hover, ring, edge, knob }
  if (key) accentCache.set(key, res)
  return res
}

/** Every card of every level and base in a mode class: what a mark sits on. */
export const allCards = (mode) =>
  LEVELS.flatMap((lv) => surfacesUnder(mode, lv.id, ["card"]))

/** Every card and page: what a status dot or text can sit on. */
export const allGrounds = (mode) =>
  LEVELS.flatMap((lv) => surfacesUnder(mode, lv.id, ["card", "page"]))

/**
 * Every surface an accent control (button, checkbox, radio, slider range,
 * the active-row bar, a checked choice card border) can sit on, across bases.
 */
export const edgeSurfaces = (mode, levelId) =>
  surfacesUnder(mode, levelId, ["page", "card", "popover", "quiet", "hover", "selected", "empty"])

/** How a base and an accent go together, from the angle between their hues. */
export function pairingOf(baseId, accentId) {
  const b = base(baseId)
  const a = accent(accentId)
  if (b.hue === null || a.neutral) return "recommended"
  const d = hueGap(b.hue, a.hue)
  if (d <= PAIRING_ANGLES.recommended) return "recommended"
  if (d >= PAIRING_ANGLES.avoid[0] && d <= PAIRING_ANGLES.avoid[1]) return "avoid"
  return "ok"
}

/** Every base x accent pairing. */
export const pairing = () =>
  Object.fromEntries(
    BASES.map((b) => [b.id, Object.fromEntries(ACCENTS.map((a) => [a.id, pairingOf(b.id, a.id)]))])
  )

/** A point of the accent curve at a degree and step, fitted to sRGB. */
const curveAt = (hue, step) => {
  const k = onCurve(hue, step)
  return fit([k.l, k.c, hue])
}

/**
 * The status tokens of a mode, identical for every base, level and accent
 * (spec "Statuses"): solid, text, wash strength and chart line per status.
 * Light solids clear 3:1 on every card; Critical sits 0.08 darker than
 * Warning and 0.15 apart in OKLab.
 */
export function statusTokens(mode) {
  if (!statuses.has(mode)) statuses.set(mode, solveStatuses(mode))
  return statuses.get(mode)
}
const statuses = new Map()

function solveStatuses(mode) {
  const cards = allCards(mode)
  const dir = mode === "light" ? -0.002 : 0.002
  const graphite = schemeOf(mode, "balanced", "graphite").card
  // Solids carry meaning on their own (dots, icons): in Light the brightest
  // step from STATUS_STEP on that still clears 3:1 on every card; Dark's
  // step already does. Critical then steps deeper until it sits 0.08 darker
  // than Warning, so the two part by lightness too.
  const solidStep = (h) => {
    if (mode === "dark") return STATUS_STEP.dark
    for (let st = STATUS_STEP.light; st <= 900; st += 10)
      if (Math.min(...cards.map((c) => contrast(curveAt(h, st), c))) >= 3) return st
    return 900
  }
  const steps = Object.fromEntries(Object.entries(STATUS_HUES).map(([n, h]) => [n, solidStep(h)]))
  const warnL = curveAt(STATUS_HUES.warn, steps.warn)[0]
  const warnSolid = curveAt(STATUS_HUES.warn, steps.warn)
  const apart = (d) => warnL - d[0] >= 0.08 && distance(warnSolid, d) > 0.15
  while (!apart(curveAt(STATUS_HUES.danger, steps.danger)) && steps.danger < 900)
    steps.danger += 10
  return Object.fromEntries(
    Object.entries(STATUS_HUES).map(([name, h]) => {
      const solid = curveAt(h, steps[name])
      const tone = curveAt(h, STATUS_TEXT_STEP[mode])
      let text = tone
      for (let l = mode === "light" ? 0.9 : 0.3; l > 0.1 && l < 0.99; l += dir) {
        text = fit([l, tone[1], h])
        if (Math.min(...cards.map((c) => contrast(text, c))) >= STATUS_TEXT[mode]) break
      }
      const line = curveAt(h, STATUS_LINE_STEP[mode])
      const pigment = mode === "light" ? line : solid
      let alpha = 0
      while (alpha < 0.5 && contrast(overlay(graphite, pigment, alpha), graphite) < STATUS_WASH[mode])
        alpha += 0.0025
      return [name, { solid, text, alpha, line, pigment, ...labelInks(mode, name, h), ...iconInks(mode, name, h, solid) }]
    })
  )
}

/** Two overlays of the same colour stacked: one overlay of this strength. */
export const stack = (a, b) => 1 - (1 - a) * (1 - b)

/** A status word on its own: on cards (a lit row included) and on the page. */
function labelInks(mode, name, h) {
  const rule = STATUS_LABEL[mode]
  const hue = rule.hues?.[name] ?? h
  const chroma = rule.chroma ?? curveAt(h, STATUS_TEXT_STEP[mode])[1] * rule.times
  const on = (names, looks) => {
    const under = LEVELS.flatMap((lv) => surfacesUnder(mode, lv.id, names, looks))
    const step = mode === "light" ? -0.002 : 0.002
    for (let l = mode === "light" ? 0.9 : 0.3; l > 0.1 && l < 0.99; l += step) {
      const colour = fit([l, Math.min(chroma, maxChroma(l, hue)), hue])
      if (Math.min(...under.map((x) => contrast(colour, x))) >= rule.ratio) return colour
    }
    throw new Error(`${name} ${mode}: no label clears ${rule.ratio}:1`)
  }
  // Dark's page is darker than its cards: what reads on a card reads there.
  const label = on(["card", "row"])
  if (mode === "dark") return { label, pageLabel: label, dualLabel: label }
  return { label, pageLabel: on(["page"], ["light"]), dualLabel: on(["page"], ["dual"]) }
}

/** A status icon beside a plain word. The word is read, the icon only seen, so
 *  in Light it takes the label's clean hue at the solid's lightness, deeper only
 *  where 3:1 asks. Dark's label is bright already. */
function iconInks(mode, name, h, solid) {
  if (mode === "dark") {
    const { label } = labelInks(mode, name, h)
    return { icon: label, pageIcon: label, dualIcon: label }
  }
  const { hues, chroma } = STATUS_LABEL.light
  const on = (names, looks) => {
    const under = LEVELS.flatMap((lv) => surfacesUnder(mode, lv.id, names, looks))
    for (let l = solid[0]; l > 0.1; l -= 0.002) {
      const colour = fit([l, Math.min(chroma, maxChroma(l, hues[name])), hues[name]])
      if (Math.min(...under.map((x) => contrast(colour, x))) >= 3) return colour
    }
    throw new Error(`${name}: no icon clears 3:1`)
  }
  return { icon: on(["card", "row"]), pageIcon: on(["page"], ["light"]), dualIcon: on(["page"], ["dual"]) }
}

/* The inks and shares a fill is laid from differ by what it stands on: one
   set for cards and everything on them, one for the page (ON names below). */
export const ON = ["wash", "press-ink", "row-a", "quiet-a", "still-a", "hover-a", "again-a", "track-a", "selected-a", "control-hover-a", "control-selected-a", "readonly-a"]

const washed = new WeakMap()
/** The inks and shares of a set of neutrals (spec ON_SURFACE). */
export function washTokens(cls, s) {
  if (!washed.has(s)) washed.set(s, solveWash(cls, s))
  return washed.get(s)
}

function solveWash(cls, s) {
  const w = washOf(cls, s)
  const dark = cls === "dark"
  const rest = dark ? CONTROL_REST : 0
  const card = {
    wash: w.ink,
    "press-ink": w.ink,
    "row-a": w.row,
    "quiet-a": w.quiet,
    "still-a": w.track,
    "hover-a": w.hover,
    "again-a": w.hover,
    "track-a": w.empty,
    "selected-a": w.selected,
    "control-hover-a": stack(rest, w.hover),
    "control-selected-a": stack(rest, w.selected),
    // Light's read-only field is a quiet fill; Dark's has none, only its line.
    "readonly-a": dark ? 0 : w.quiet,
  }
  // A lit control goes past the pale page too, or it blends into it.
  let page = dark ? card : { ...card, "still-a": w.track * STILL_ON_PAGE, "control-hover-a": w.pageLit }
  if (s.lifted) {
    const p = pageWashOf(s, w)
    page = {
      wash: p.ink,
      "press-ink": p.press,
      "row-a": p.quiet,
      "quiet-a": p.quiet,
      "still-a": p.track,
      "hover-a": p.hover,
      "again-a": 1,
      "track-a": p.track,
      "selected-a": p.selected,
      // Its own white with the cards' step on it, wherever it stands.
      "control-hover-a": w.hover,
      "control-selected-a": p.selected,
      "readonly-a": p.quiet,
    }
  }
  return {
    card,
    page,
    line: w.line,
    shared: {
      "--line-a": w.border,
      "--control-a": rest,
      // The lit tab: the card in Light, one hover step off its track in Dark.
      "--pill-a": dark ? w.hover : 1,
      "--clean-a": dark ? 0 : 1,
    },
  }
}

const painted = new WeakMap()
/** Every ink and share a set of neutrals lays its fills from, by CSS name. */
function paints(cls, s) {
  if (painted.has(s)) return painted.get(s)
  const w = washTokens(cls, s)
  const same = { ...w.shared, "--line-ink": w.line, "--pill-ink": cls === "dark" ? w.card.wash : s.card, "--card": s.card }
  for (const [n, x] of Object.entries(statusTokens(cls))) {
    same[`--${n}-ink`] = x.pigment
    same[`--${n}-a`] = x.alpha
    if (n === "danger") same["--danger-hover-a"] = x.alpha * DANGER_HOVER
  }
  const on = (set) => ({ ...same, ...Object.fromEntries(Object.entries(set).map(([k, v]) => [`--${k}`, v])) })
  painted.set(s, { card: on(w.card), page: on(w.page) })
  return painted.get(s)
}

/**
 * What a token of ON_SURFACE looks like on a surface: the same sums the
 * browser does, so the rules can read every fill where it really stands.
 */
export function standsAs(name, cls, s, surface, spot = surface === s.page ? "page" : "card") {
  const set = paints(cls, s)[spot]
  const [ink, share, over] = ON_SURFACE[name]
  const under =
    over === null || over === "--surface" || (over === "--control-ground" && cls === "dark")
      ? surface
      : over === "--card" || over === "--control-ground" ? s.card : standsAs(over, cls, s, surface, spot)
  return overlay(under, set[ink], set[share])
}

/** The surfaces of a look that something can stand on (spec SURFACES). */
export function surfacesOf(cls, s) {
  return {
    page: s.page,
    card: s.card,
    popover: s.popover,
    quiet: s.quiet,
  }
}

export { LOOKS, classOf, maxChroma }
