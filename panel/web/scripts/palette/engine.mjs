/**
 * The neutral engine. Every surface, text, outline and highlight is
 *
 *   a role    how far it stands off the card (a contrast ratio) and how much
 *             of the tint it carries: one table for every hue (spec FILLS,
 *             CONTRAST)
 *   a level   crisp, balanced, soft: contrast falls and tint rises (spec
 *             CONTRAST, TINT)
 *   a hue     any degree, or null for none. Never looked at by name.
 *
 * Hues differ in how much colour they can hold at a lightness (yellow a lot
 * near white, blue little). `tinted` allows for that, and is the only place that
 * knows about hue.
 */
import { contrast, fit, fromSrgb, maxChroma, overlay, srgb } from "./color.mjs"
import {
  CHART_INK,
  CONTRAST,
  DARK_CARD,
  FILLS,
  FULL_TINT,
  HEAT_INK,
  HOLD,
  LEVELS,
  NIGHT,
  OUTLINE,
  PAGE_LIT,
  TINT,
  WEIGHT,
} from "./spec.mjs"

/** The three modes; Dual shares the .light class with Light. */
export const LOOKS = ["light", "dual", "dark"]
/** The class a mode's colours hang on. */
export const classOf = (mode) => (mode === "dark" ? "dark" : "light")

const levelIndex = (levelId) => LEVELS.findIndex((l) => l.id === levelId)

const holds = new Map()
/** A base's chroma for an amount of tint: one value per hue, at any lightness. */
export function tinted(hue, amount) {
  if (!holds.has(hue))
    holds.set(hue, Math.min(1, maxChroma(HOLD.l, hue) / HOLD.full))
  return FULL_TINT * amount * holds.get(hue)
}

function at(l, hue, amount) {
  if (hue === null || amount <= 0) return [l, 0, 0]
  return fit([l, Math.min(tinted(hue, amount), maxChroma(l, hue) * 0.95), hue])
}

/** The colour standing `ratio` off an anchor: way -1 darker, 1 lighter. */
export function off(anchor, ratio, way, hue, amount) {
  let [lo, hi] = way < 0 ? [0, anchor[0]] : [anchor[0], 1]
  let colour = anchor
  for (let i = 0; i < 24; i++) {
    const l = (lo + hi) / 2
    colour = at(l, hue, amount)
    const far = contrast(colour, anchor) > ratio
    if (way < 0 ? far : !far) lo = l
    else hi = l
  }
  return colour
}

const schemes = new Map()

/**
 * Every neutral of a mode, a level and a base hue (null: no hue). Highlights
 * included: they take the base in every mode, never the accent. Dual is
 * Light with another sidebar.
 */
export function scheme(mode, levelId, baseHue) {
  const key = `${mode}/${levelId}/${baseHue}`
  if (!schemes.has(key)) schemes.set(key, solve(mode, levelId, baseHue))
  return schemes.get(key)
}

function solve(mode, levelId, base) {
  const i = levelIndex(levelId)
  const t = TINT[i]
  const card =
    mode === "dark" ? at(DARK_CARD[levelId], base, t * WEIGHT.card) : [1, 0, 0]
  const s = neutrals(classOf(mode), i, base, card, t, FILLS[mode])
  s.sidebar = sidebar(mode, levelId, base, s)
  // Dual's sidebar is a Dark surface whose card is the night colour: every
  // neutral inside it comes from the same offsets.
  if (mode === "dual")
    s.night = neutrals("dark", i, base, s.sidebar.fill, NIGHT.tint[i])
  return s
}

/** Every neutral around a card: Light's steps go down from it, Dark's up. */
function neutrals(cls, i, base, card, t, look = FILLS[cls]) {
  const dark = cls === "dark"
  const k = CONTRAST
  const way = dark ? 1 : -1
  const own = FILLS[cls]
  const fill = ([ratio, weight]) =>
    off(card, 1 + (ratio - 1) * k.spread[i], way, base, t * weight)
  const ink = (ratio) => off(card, ratio, way, base, t * WEIGHT.ink)
  const line = (ratio, weight = WEIGHT.line) =>
    off(card, ratio, way, base, t * weight)

  const page = off(card, look.page[0][i], -1, base, t * look.page[1])
  const text = ink(k.text[i])
  const muted = ink(k.muted[i])
  const border = line(k.line[i])
  const hover = fill(own.hover)
  // Dark's menus float one step above the card; their highlight steps off them.
  const popover = dark
    ? off(card, OUTLINE.popover, 1, base, t * own.row[1])
    : card
  const strong = k.control[i] * OUTLINE.set
  return {
    card,
    page,
    /** Dual: where something lit on the page lands. */
    lifted: look.lifted ? off(card, look.lifted[0], -1, base, t * look.lifted[1]) : null,
    popover,
    row: fill(own.row),
    hover,
    selected: fill(own.selected),
    menuHover: dark
      ? off(popover, contrast(hover, card), 1, base, t * own.hover[1])
      : hover,
    /** For what is not a highlight. */
    quiet: fill(own.quiet),
    track: fill(own.track),
    border,
    control: line(k.control[i]),
    /** The outline of a control holding a value. */
    set: line(strong),
    box: line(Math.max(OUTLINE.box, strong)),
    boxHover: line(Math.max(OUTLINE.box, strong) * OUTLINE.boxHover),
    placeholder: ink(k.placeholder[i]),
    muted,
    text,
    /** The empty part of a meter: a fill, in the highlights' tint. */
    empty: off(card, OUTLINE.empty, way, base, t * own.hover[1]),
    off: line(OUTLINE.off, WEIGHT.off),
    offHover: line(OUTLINE.offHover, WEIGHT.off),
    /** Data marks and heat: greys of the base, never the accent. */
    chart: CHART_INK[cls].map((ratio) => line(ratio, WEIGHT.chart)),
    heat: HEAT_INK[cls].map((ratio) => line(ratio, WEIGHT.heat)),
    shadow: at(0.3, base, t * WEIGHT.shadow),
  }
}

/** The sidebar is part of the frame, so it always takes the base. A hovered
 *  item and the current one share one fill (`item`). */
function sidebar(mode, levelId, base, s) {
  if (mode === "dual") {
    const { l, item } = NIGHT
    const t = NIGHT.tint[levelIndex(levelId)]
    const deep = (dl, weight) => at(l[levelId] + dl, base, t * weight)
    return {
      night: true,
      fill: deep(0, 1),
      item: deep(item, 1.5),
      text: at(0.95, base, t * 0.3),
      muted: at(0.78, base, t * 0.5),
      itemText: [1, 0, 0],
    }
  }
  return {
    night: false,
    fill:
      mode === "dark"
        ? at((s.page[0] + s.card[0]) / 2, base, TINT[levelIndex(levelId)])
        : s.card,
    item: s.hover,
    text: s.text,
    muted: s.muted,
    itemText: s.text,
  }
}

/** The share of an ink that lands `ratio` off a card when laid on it. */
export function shareFor(ink, card, ratio) {
  let a = 0
  while (a < 1 && contrast(overlay(card, ink, a), card) < ratio) a += 0.0005
  return a
}

/** The way from a surface to a colour on it, carried on as far as sRGB goes:
 *  laid back over the surface, a share of it lands on that colour. */
function inkFrom(card, colour) {
  const [from, to] = [srgb(card), srgb(colour)]
  const far = Math.min(
    ...from.map((v, i) => {
      const d = to[i] - v
      return Math.abs(d) < 1e-6 ? Infinity : ((d > 0 ? 1 : 0) - v) / d
    }),
    1 / 0.16
  )
  const [l, c, h] = fromSrgb(from.map((v, i) => v + (to[i] - v) * far))
  return colour[1] === 0 ? [l, 0, 0] : fit([l, c, h])
}

/**
 * The inks and shares every fill and separator is laid from (spec
 * ON_SURFACE). `ink`: the way from the card to the hover, in both modes, so a
 * fill is tinted as it gets stronger. `line`: the same for the separator.
 */
export function washOf(mode, s) {
  const ink = inkFrom(s.card, s.hover)
  const line = inkFrom(s.card, s.border)
  const share = (name) => shareFor(ink, s.card, contrast(s[name], s.card))
  return {
    ink,
    line,
    row: share("row"),
    quiet: share("quiet"),
    track: share("track"),
    empty: share("empty"),
    hover: share("hover"),
    /** A lit white control on a pale page: one hover step past the page. */
    pageLit: shareFor(ink, s.card, contrast(overlay(s.page, ink, share("hover")), s.card)),
    selected: share("selected"),
    border: shareFor(line, s.card, contrast(s.border, s.card)),
  }
}

/**
 * The same for what stands on Dual's page: fills go up toward the card, with
 * the card for ink (spec PAGE_LIT). What is pressed goes down, in the ink the
 * cards use.
 */
export function pageWashOf(s, card) {
  const up = (ratio) => {
    let a = 0
    while (a < 1 && contrast(overlay(s.page, s.card, a), s.card) > ratio) a += 0.0005
    return a
  }
  const lifted = up(contrast(s.lifted, s.card))
  return {
    ink: s.card,
    press: card.ink,
    hover: lifted,
    track: lifted,
    quiet: up(PAGE_LIT.quiet),
    selected: shareFor(card.ink, s.page, PAGE_LIT.pressed),
  }
}
