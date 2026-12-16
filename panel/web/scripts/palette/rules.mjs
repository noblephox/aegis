/**
 * The palette's hard rules (docs/COLOR.md, "Strict rules"). Every
 * combination of mode x level x base x accent must pass, and 24 trial hues; `npm run
 * palette:check` and the tests fail otherwise. Each rule has an id so the
 * guide, the skill and a failure message all point at the same thing.
 */
import {
  contrast,
  distance,
  hueGap,
  fit,
  inGamut,
  overlay,
} from "./color.mjs"
import {
  LOOKS,
  MODES,
  accentTokens,
  allCards,
  classOf,
  edgeSurfaces,
  onCurve,
  pairing,
  schemeOf,
  stack,
  washTokens,
  allGrounds,
  litSurfaces,
  standsAs,
  statusTokens,
  surfacesOf,
} from "./build.mjs"
import { scheme, washOf } from "./engine.mjs"
import {
  ACCENT_MIN_CHROMA,
  ACCENTS,
  BASES,
  CONTROL_REST,
  LEVELS,
  STATUS_TEXT,
  STATUS_WASH,
} from "./spec.mjs"

/* R21: how far a fill stands off whatever it sits on, at least. A highlight and
   a label are small and must show at a glance; a row and a quiet block are wide. */
export const STANDS = {
  "--state-hover": 1.14,
  "--accent": 1.14,
  "--state-selected": 1.19,
  "--control-on": 1.19,
  "--label": 1.1,
  "--segment-track": 1.1,
  "--track": 1.1,
  "--skeleton": 1.06,
  "--heat-empty": 1.06,
  "--table-hover": 1.045,
  "--muted": 1.06,
  "--secondary": 1.06,
  "--border": 1.2,
}
/* Pressed on Dual's page goes down, beside white controls: a smaller step tells. */
const PRESSED = ["--state-selected", "--control-on"]
/* And what a lit fill adds to the fill it lies on. */
const ADDS = [["--label-hover", "--label", 1.1], ["--secondary-hover", "--secondary", 1.12], ["--press", "--table-hover", 1.12], ["--danger-bg-hover", "--danger-bg", 1.05]]

/* R23: the fills of a control, each told from the others on every surface. On a
   white card disabled and at rest share the white: half strength tells them. */
export const APART = 1.035

/** Hues nobody picked: the engine must hold for them as for the bases (R12). */
export const TRIAL_HUES = Array.from({ length: 24 }, (_, i) => i * 15 + 7)

const FILLS_WITH_TEXT = ["card", "page", "popover", "row", "hover", "selected", "menuHover", "quiet", "track"]

export function audit() {
  const errors = []
  const fail = (rule, where, msg) => errors.push(`${rule} ${where}: ${msg}`)
  const ratio = (n) => n.toFixed(2)

  const hues = [...BASES.map((b) => [b.hue, b.id]), ...TRIAL_HUES.map((h) => [h, `${h}°`])]

  for (const mode of LOOKS)
    for (const lv of LEVELS) {
      // What every hue is measured against: the same roles with no hue.
      const plain = scheme(mode, lv.id, null)
      for (const [b, name] of hues) {
        const where = `${mode}/${lv.id}/${name}`
        const s = scheme(mode, lv.id, b)
        const on = (x, y) => contrast(s[x], s[y])

        // R1 text: AAA body text, AA secondary text, on every fill.
        for (const name of FILLS_WITH_TEXT) {
          if (on("text", name) < 7) fail("R1", where, `text on ${name} ${ratio(on("text", name))} < 7`)
          if (on("muted", name) < 4.5) fail("R1", where, `muted text on ${name} ${ratio(on("muted", name))} < 4.5`)
        }
        // R2 no glare: text on a card stays under 17:1.
        if (on("text", "card") > 17) fail("R2", where, `text on card ${ratio(on("text", "card"))} > 17`)
        // R3 placeholder, control outlines and unticked boxes stay findable.
        for (const name of ["page", "card"])
          if (on("placeholder", name) < 2.8) fail("R3", where, `placeholder on ${name} ${ratio(on("placeholder", name))} < 2.8`)
        if (on("control", "card") < 1.45) fail("R3", where, `control outline ${ratio(on("control", "card"))} < 1.45`)
        if (on("box", "card") < 2.3) fail("R3", where, `unticked box ${ratio(on("box", "card"))} < 2.3`)
        if (on("set", "control") < 1.05) fail("R3", where, "a set control's outline is no stronger than an unset one's")
        // R4 separators are quiet.
        if (on("border", "card") < 1.2 || on("border", "card") > 1.75)
          fail("R4", where, `separator on card ${ratio(on("border", "card"))} outside 1.2-1.75`)
        // R5 surfaces part by lightness: the card is the lightest but for
        // Dark's menus, and hovers never blend into the page.
        if (on("page", "card") < 1.09) fail("R5", where, `page and card only ${ratio(on("page", "card"))} apart`)
        if (on("row", "page") < 1.025) fail("R5", where, `hovered row and page only ${on("row", "page").toFixed(3)} apart`)
        if (on("menuHover", "popover") < 1.06) fail("R5", where, "a menu's highlight blends into the menu")

        // R6 text is a tinted ink, never a colour; no hue, no tint.
        if (s.text[1] > 0.04) fail("R6", where, `text chroma ${s.text[1].toFixed(3)} > 0.04`)
        for (const name of ["page", "card", "border", "text", "quiet"])
          if (b === null && s[name][1] > 0.001) fail("R6", where, `${name} has a tint without a base hue`)

        // R9 everything fits sRGB.
        for (const [name, colour] of Object.entries(s))
          for (const c of Array.isArray(colour?.[0]) ? colour : Array.isArray(colour) ? [colour] : [])
            if (!inGamut(c)) fail("R9", where, `${name} out of sRGB`)

        // R12 colour agnostic: every role stands as far off the card for any
        // hue as it does with none.
        for (const name of ["page", "row", "hover", "selected", "quiet", "track", "border", "control", "box", "text", "muted"]) {
          const drift = Math.abs(on(name, "card") / contrast(plain[name], plain.card) - 1)
          if (drift > 0.02) fail("R12", where, `${name} drifts ${(drift * 100).toFixed(1)}% with the hue`)
        }

        // R13 two highlight steps, and their see-through twins land on them.
        if (on("selected", "hover") < 1.05) fail("R13", where, "selected is no stronger than hover")
        const w = washOf(mode, s)
        for (const state of ["hover", "selected"]) {
          const have = contrast(overlay(s.card, w.ink, w[state]), s.card)
          if (Math.abs(have - on(state, "card")) > 0.02)
            fail("R13", where, `${state} wash ${have.toFixed(3)} off the card, its step ${on(state, "card").toFixed(3)}`)
        }

        // R21 every fill stands off every surface it can sit on, and text
        // reads on it: the page, a card, a popover, a quiet
        // block, and the night sidebar.
        const grounds = Object.entries(surfacesOf(classOf(mode), s)).map(([n, x]) => [n, classOf(mode), s, x])
        if (s.night) grounds.push(["night sidebar", "dark", s.night, s.night.card])
        for (const [spot, cls, set, under] of grounds) {
          const as = (token) => standsAs(token, cls, set, under)
          for (const [token, least] of Object.entries(STANDS))
            if (contrast(as(token), under) < (spot === "page" && mode === "dual" && PRESSED.includes(token) ? 1.09 : least))
              fail("R21", where, `${token} on the ${spot} ${contrast(as(token), under).toFixed(3)} < ${least}`)
          if (contrast(as("--border"), under) > 1.75) fail("R4", where, `separator on the ${spot} over 1.75`)
          for (const [token, rest, least] of ADDS)
            if (contrast(as(token), as(rest)) < least)
              fail("R21", where, `${token} on the ${spot} only ${contrast(as(token), as(rest)).toFixed(3)} off ${rest}`)
          // A status wash parts by colour as well as by light: danger's, the
          // palest, sets the floor.
          for (const n of ["ok", "warn", "info", "danger"])
            if (distance(as(`--${n}-bg`), under) < 0.022) fail("R21", where, `--${n}-bg blends into the ${spot} ${distance(as(`--${n}-bg`), under).toFixed(3)}`)
          // R23 at rest, lit, pressed and disabled (no fill) part on every surface.
          const lit = as("--control-hover")
          const look = { rest: overlay(under, cls === "dark" ? washTokens(cls, set).card.wash : set.card, cls === "dark" ? CONTROL_REST : 1), lit, pressed: as("--control-on"), disabled: under }
          const states = Object.entries(look)
          for (const [i, [a, x]] of states.entries())
            for (const [b, y] of states.slice(i + 1))
              if (!(a === "rest" && b === "disabled" && contrast(x, under) < 1.001) && contrast(x, y) < APART)
                fail("R23", where, `a control ${a} and ${b} on the ${spot} only ${contrast(x, y).toFixed(3)} apart`)
          // And in a status box, lit from its white and from the box.
          if (BASES.some((x) => x.id === name)) for (const n of ["ok", "warn", "info", "danger"]) {
            const t = statusTokens(cls)[n], box = as(`--${n}-bg`)
            const on = cls === "dark" ? overlay(box, t.pigment, t.alpha) : overlay(set.card, t.pigment, stack(t.alpha, t.alpha))
            if (contrast(on, box) < 1.1) fail("R23", where, `a lit control in a ${n} box on the ${spot} only ${contrast(on, box).toFixed(3)} off it`)
          }
          if (contrast(standsAs("--label", cls, set, lit), lit) < 1.12) fail("R21", where, `a label in a lit control on the ${spot}`)
          for (const token of ["--state-hover", "--state-selected", "--label", "--muted", "--table-hover", "--label-hover"]) {
            if (contrast(set.text, as(token)) < (token === "--label-hover" ? 4.5 : 6)) fail("R1", where, `text on ${token} on the ${spot} ${ratio(contrast(set.text, as(token)))}`)
            if (token !== "--label-hover" && contrast(set.muted, as(token)) < 4.5) fail("R1", where, `muted text on ${token} on the ${spot} ${ratio(contrast(set.muted, as(token)))} < 4.5`)
          }
        }

        // R18 a highlight wears the base's hue, in every mode.
        for (const name of ["row", "hover", "selected", "menuHover"])
          if (b === null ? s[name][1] > 0.001 : hueGap(s[name][2], b) > 3)
            fail("R18", where, `${name} is not in the base's hue`)
        // R19 from the card down. Light: hovered row, page, hover, selected; its
        // page is pale and a highlight goes past it. Dual: hovered row, hover,
        // selected, page; its page is the deepest, and what is lit on it goes up.
        const steps = {
          light: [["row", "card", 1.05], ["page", "row", 1.04], ["hover", "page", 1.035], ["selected", "hover", 1.05]],
          dual: [["row", "card", 1.05], ["hover", "row", 1.08], ["selected", "hover", 1.05]],
        }
        for (const [x, y, least] of steps[mode] ?? [])
          if (on(x, y) < least) fail("R19", where, `${x} and ${y} only ${on(x, y).toFixed(3)} apart`)
        if (mode === "dual") {
          if (contrast(s.page, s.card) <= contrast(s.selected, s.card) - 0.01) fail("R19", where, "the page is not the deepest surface")
          for (const token of ["--state-hover", "--control-hover", "--label", "--muted"])
            if (standsAs(token, "light", s, s.page)[0] <= s.page[0]) fail("R19", where, `${token} does not go up from the page`)
          // A lit control is told from a resting white one, too.
          if (contrast(standsAs("--control-hover", "light", s, s.page), s.card) < 1.12) fail("R19", where, "a lit control on the page looks like a resting one")
        }

        // R20 a sidebar carries its own texts, and always the base's hue.
        const r = s.sidebar
        for (const [name, f] of [["sidebar", r.fill], ["its lit item", r.item]]) {
          if (contrast(r.text, f) < 7) fail("R20", where, `text on ${name} < 7`)
          if (contrast(r.muted, f) < 4.5) fail("R20", where, `muted text on ${name} < 4.5`)
          if (b === null ? f[1] > 0.001 : f[1] > 0.001 && hueGap(f[2], b) > 3)
            fail("R20", where, `${name} is not in the base's hue`)
        }
        if (contrast(r.item, r.fill) < 1.12) fail("R20", where, "the lit item blends into the sidebar")
      }
    }

  // R20 the night sidebar's own focus ring.
  for (const lv of LEVELS)
    for (const b of BASES) {
      const r = schemeOf("dual", lv.id, b.id).sidebar
      for (const a of ACCENTS) {
        const ring = a.neutral ? [0.76, 0, 0] : accentTokens("dark", lv.id, a.id).ring
        for (const [name, f] of [["sidebar", r.fill], ["its lit item", r.item]])
          if (contrast(ring, f) < 3) fail("R20", `${lv.id}/${b.id}/${a.id}`, `sidebar ring on ${name} < 3`)
      }
    }

  // R11 crisp -> balanced -> soft: contrast falls in every text and outline,
  // and tint rises.
  for (const b of [...BASES.map((x) => x.hue), ...TRIAL_HUES]) {
    for (const mode of LOOKS)
      for (const name of ["text", "muted", "placeholder", "control", "border"])
        for (let i = 1; i < LEVELS.length; i++) {
          const [x, y] = [LEVELS[i - 1], LEVELS[i]].map((lv) => {
            const s = scheme(mode, lv.id, b)
            return contrast(s[name], s.card)
          })
          if (y > x * 0.94) fail("R11", `${mode}/${b}`, `${name} barely changes from ${LEVELS[i - 1].id} (${ratio(x)}) to ${LEVELS[i].id} (${ratio(y)})`)
        }
    if (b === null) continue
    for (const mode of LOOKS)
      for (const name of ["page", "border"])
        for (let i = 1; i < LEVELS.length; i++)
          if (scheme(mode, LEVELS[i].id, b)[name][1] <= scheme(mode, LEVELS[i - 1].id, b)[name][1])
            fail("R11", `${mode}/${b}`, `the ${name}'s tint does not rise from ${LEVELS[i - 1].id} to ${LEVELS[i].id}`)
  }

  for (const mode of MODES)
    for (const lv of LEVELS)
      for (const a of ACCENTS) {
        const where = `${mode}/${lv.id}/${a.id}`
        const t = accentTokens(mode, lv.id, a.id)
        if (!t.neutral) {
          // R7 accent ink: 4.5:1 on the fill and on its hover.
          for (const fill of ["primary", "hover"]) {
            const r = contrast(t.ink, t[fill])
            if (r < 4.5) fail("R7", where, `ink on ${fill} ${ratio(r)} < 4.5`)
          }
          // R8 (relaxed by decision): accents may sit on status hues.
          for (const colour of [t.primary, t.hover, t.ring, t.ink])
            if (!inGamut(colour)) fail("R9", where, "accent colour out of sRGB")
        }
        if (!t.neutral) {
          const worst = Math.min(...litSurfaces(mode, lv.id).map((x) => contrast(t.ring, x)))
          if (worst < 3) fail("R7", where, `ring on a surface or a highlight on it ${ratio(worst)} < 3`)
        }
      }

  // R10 charts are neutral: greys of the base, the same for every accent. The
  // first two marks read on their own (3:1), the first four part clearly, and
  // the page's text stays readable on every heat step. Anything with a colour
  // is a status, which no grey can be taken for.
  for (const mode of MODES) {
    const lines = Object.values(statusTokens(mode)).map((x) => x.line)
    for (const lv of LEVELS)
      for (const [b, name] of hues) {
        const where = `${mode}/${lv.id}/${name}`
        const s = scheme(mode, lv.id, b)
        s.chart.forEach((colour, i) => {
          if (colour[1] > 0.03) fail("R10", where, `chart-${i + 1} is a colour, not a grey`)
          if (i < 2 && contrast(colour, s.card) < 3) fail("R10", where, `chart-${i + 1} under 3:1 on a card`)
          if (i && distance(colour, s.chart[i - 1]) < (i < 4 ? 0.07 : 0.045))
            fail("R10", where, `chart-${i} and chart-${i + 1} too alike`)
          for (const line of lines)
            if (distance(colour, line) < 0.08) fail("R10", where, `chart-${i + 1} too close to a status line`)
        })
        s.heat.forEach((colour, i) => {
          if (contrast(s.text, colour) < 4.5) fail("R10", where, `text on heat-${i + 1} ${ratio(contrast(s.text, colour))} < 4.5`)
        })
      }
  }

  // R17 statuses: generated per mode, the same everywhere. Text reads at
  // least STATUS_TEXT on every card of every base and level and 4.5:1 on its
  // own wash; the wash stands STATUS_WASH off the card; the status lines are
  // distinct from each other.
  for (const mode of MODES) {
    const t = statusTokens(mode)
    const all = allCards(mode)
    for (const [name, x] of Object.entries(t)) {
      const where = `${mode}/${name}`
      const onCard = Math.min(...all.map((c) => contrast(x.text, c)))
      if (onCard < STATUS_TEXT[mode] - 0.05) fail("R17", where, `text on a card ${ratio(onCard)} < ${STATUS_TEXT[mode]}`)
      const onWash = Math.min(...(mode === "dark" ? allGrounds(mode) : all).map((c) => contrast(x.text, overlay(c, x.pigment, x.alpha))))
      if (onWash < 4.5) fail("R17", where, `text on its wash ${ratio(onWash)} < 4.5`)
      const wash = contrast(overlay(all[0], x.pigment, x.alpha), all[0])
      if (Math.abs(wash - STATUS_WASH[mode]) > 0.03) fail("R17", where, `wash ${wash.toFixed(2)}, want ${STATUS_WASH[mode]}`)
    }
    if (t.warn.solid[0] - t.danger.solid[0] < 0.08 - 1e-6 || distance(t.warn.solid, t.danger.solid) <= 0.15)
      fail("R17", mode, "Critical is not 0.08 darker than Warning and 0.15 apart")
    for (const [name, x] of Object.entries(t)) {
      const worst = Math.min(...all.map((c) => contrast(x.solid, c)))
      if (worst < 3) fail("R17", `${mode}/${name}`, `solid on a card ${ratio(worst)} < 3`)
    }
    const ls = Object.values(t).map((x) => x.line)
    for (let i = 0; i < ls.length; i++)
      for (let j = i + 1; j < ls.length; j++)
        if (distance(ls[i], ls[j]) < 0.08) fail("R17", mode, "two status lines too alike")
  }

  // R15 accents are never greyish, and every button's edge stands 3:1 off
  // every card.
  for (const mode of MODES)
    for (const a of ACCENTS.filter((x) => !x.neutral)) {
      const t = accentTokens(mode, LEVELS[0].id, a.id)
      const c = t.primary[1]
      for (const lv of LEVELS) {
        const tk = accentTokens(mode, lv.id, a.id)
        const worst = Math.min(...edgeSurfaces(mode, lv.id).map((x) => contrast(tk.edge, x)))
        if (worst < 3) fail("R15", `${mode}/${a.id}/${lv.id}`, `accent edge on a surface it sits on ${worst.toFixed(2)} < 3`)
      }
      const knobWorst = Math.min(contrast(t.knob, t.primary), contrast(t.knob, t.hover))
      if (knobWorst < 3) fail("R15", `${mode}/${a.id}`, `knob on the fill ${knobWorst.toFixed(2)} < 3`)
      if (c < ACCENT_MIN_CHROMA)
        fail("R15", `${mode}/${a.id}`, `fill chroma ${c.toFixed(3)} below ${ACCENT_MIN_CHROMA}: greyish`)
    }

  // R16 an accent is its degree on the curve: the fill is the curve at
  // ACCENT_STEP for that hue, the same in both modes; the text is near-white
  // exactly where white clears 4.5:1 on it; the hover is the curve's next
  // step wherever the text still clears 4.5:1 on it; and no two accents sit
  // closer than 12 degrees (they would look alike).
  const chromatic = ACCENTS.filter((x) => !x.neutral)
  for (const mode of MODES)
    for (const a of chromatic) {
      const t = accentTokens(mode, LEVELS[0].id, a.id)
      const k = onCurve(a.hue)
      const fill = fit([k.l, k.c, a.hue])
      const next = fit([k.l + k.hover[mode].l, k.c + k.hover[mode].c, a.hue])
      const same = (x, y) => x.every((v, n) => Math.abs(v - y[n]) < 0.002)
      if (!same(t.primary, fill)) fail("R16", `${mode}/${a.id}`, "fill is not the curve at the accent's degree")
      const whiteFits = contrast(fill, [0.99, 0.004, a.hue]) >= 4.5
      if ((t.ink[0] > 0.5) !== whiteFits)
        fail("R16", `${mode}/${a.id}`, whiteFits ? "white clears 4.5:1 but the text is dark" : "white text under 4.5:1")
      if (contrast(next, t.ink) >= 4.5 && !same(t.hover, next))
        fail("R16", `${mode}/${a.id}`, "hover is not the curve's next step though the text clears 4.5:1 on it")
    }
  for (const a of chromatic)
    for (const b of chromatic)
      if (a.id < b.id && hueGap(a.hue, b.hue) < 12)
        fail("R16", `${a.id}/${b.id}`, `only ${hueGap(a.hue, b.hue)} degrees apart`)

  const PAIRING = pairing()
  // R14 bases x accents: a pairing for every pair; Graphite and Ash go with
  // everything; every base has two recommended accents besides Ash; every
  // accent is recommended on at least one tinted base.
  for (const b of BASES)
    for (const a of ACCENTS) {
      const v = PAIRING[b.id]?.[a.id]
      if (!["recommended", "ok", "avoid"].includes(v))
        fail("R14", `${b.id}/${a.id}`, "no pairing set")
      if ((b.hue === null || a.neutral) && v !== "recommended")
        fail("R14", `${b.id}/${a.id}`, "Graphite and Ash pair with everything")
    }
  for (const b of BASES) {
    const n = ACCENTS.filter((a) => !a.neutral && PAIRING[b.id]?.[a.id] === "recommended").length
    if (n < 2) fail("R14", b.id, `only ${n} recommended accent(s) besides Ash`)
  }
  for (const a of ACCENTS.filter((x) => !x.neutral))
    if (!BASES.some((b) => b.hue !== null && PAIRING[b.id]?.[a.id] === "recommended"))
      fail("R14", a.id, "recommended on no tinted base")

  return errors
}
