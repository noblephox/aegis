/**
 * Colour math for the Ashy palette: OKLCH <-> sRGB, gamut, WCAG contrast.
 * Zero dependencies; shared by scripts/palette.mjs and the tests.
 */

/** @typedef {[l: number, c: number, h: number]} Oklch */

/** OKLCH -> linear sRGB (unclipped). */
export function linearRgb([l, c, h]) {
  const rad = (h * Math.PI) / 180
  const a = c * Math.cos(rad)
  const b = c * Math.sin(rad)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ]
}

const EPS = 1e-4

export function inGamut(colour) {
  return linearRgb(colour).every((v) => v >= -EPS && v <= 1 + EPS)
}

/** The most chroma hue `h` holds at lightness `l` inside sRGB. */
export function maxChroma(l, h) {
  let lo = 0
  let hi = 0.4
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (inGamut([l, mid, h])) lo = mid
    else hi = mid
  }
  return lo
}

/** Keeps a colour inside sRGB by lowering its chroma (never its hue or lightness). */
export function fit([l, c, h]) {
  return [l, Math.min(c, maxChroma(l, h)), h]
}

/** WCAG relative luminance. */
export function luminance(colour) {
  const [r, g, b] = linearRgb(colour).map((v) => Math.min(1, Math.max(0, v)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2 contrast ratio. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Euclidean distance in OKLab. */
export function distance(a, b) {
  const lab = ([l, c, h]) => {
    const rad = (h * Math.PI) / 180
    return [l, c * Math.cos(rad), c * Math.sin(rad)]
  }
  const [x, y] = [lab(a), lab(b)]
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

/** Smallest angle between two hues, in degrees. */
export function hueGap(a, b) {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

const round = (n, digits) => Number(n.toFixed(digits))

/** `oklch(L C H)` with stable rounding, guaranteed inside sRGB (C 0 drops the hue to 0). */
export function css([l, c, h]) {
  const rl = round(l, 3)
  const rh = round(h, 1)
  const capped = c === 0 ? 0 : Math.min(c, maxChroma(rl, rh))
  const cc = Math.floor(capped * 10000 + 1e-9) / 10000
  return `oklch(${rl} ${cc} ${cc === 0 ? 0 : rh})`
}

/** sRGB hex, for comments and swatches. */
export function hex(colour) {
  const encode = (v) => {
    const x = Math.min(1, Math.max(0, v))
    const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
    return Math.round(s * 255)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${linearRgb(colour).map(encode).join("")}`
}

/** Parses `oklch(L C H)` (plain numbers only). */
export function parse(text) {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(text.trim())
  if (!m) throw new Error(`not a plain oklch() colour: ${text}`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/**
 * Moves lightness from `from` toward `to` in small steps until `ok(colour)`
 * holds; returns the first colour that passes, fitted to sRGB, or null.
 */
export function solveLightness(from, to, c, h, ok) {
  const step = from < to ? 0.002 : -0.002
  for (let l = from; step > 0 ? l <= to : l >= to; l += step) {
    const colour = fit([l, c, h])
    if (ok(colour)) return colour
  }
  return null
}

/** OKLCH -> gamma-encoded sRGB channels in 0..1 (clipped). */
export function srgb(colour) {
  return linearRgb(colour).map((v) => {
    const x = Math.min(1, Math.max(0, v))
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
  })
}

/** OKLab lightness of gamma-encoded sRGB channels. */
export function lightnessOfSrgb([r, g, b]) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const [R, G, B] = [lin(r), lin(g), lin(b)]
  const l = 0.4122214708 * R + 0.5363288655 * G + 0.0514459929 * B
  const m = 0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B
  const s = 0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B
  return (
    0.2104542553 * Math.cbrt(l) +
    0.793617785 * Math.cbrt(m) -
    0.0040720958 * Math.cbrt(s)
  )
}

/**
 * The lightness step of `top` laid over `surface` at `alpha` (0..1), as the
 * browser composites it: in gamma-encoded sRGB. Same as
 * color-mix(in srgb, top alpha, surface).
 */
export function overlayStep(surface, top, alpha) {
  const a = srgb(surface)
  const b = srgb(top)
  const mixed = a.map((v, i) => v + alpha * (b[i] - v))
  return lightnessOfSrgb(mixed) - lightnessOfSrgb(a)
}

/** Gamma-encoded sRGB channels -> OKLCH. */
export function fromSrgb([r, g, b]) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const [R, G, B] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * R + 0.5363288655 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720958 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B2 = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const h = (Math.atan2(B2, A) * 180) / Math.PI
  return [L, Math.hypot(A, B2), h < 0 ? h + 360 : h]
}

/** color-mix(in srgb, top alpha, surface), as OKLCH. */
export function overlay(surface, top, alpha) {
  const a = srgb(surface)
  const b = srgb(top)
  return fromSrgb(a.map((v, i) => v + alpha * (b[i] - v)))
}

/** color-mix(in oklab, a, b) at share t of b, as OKLCH. */
export function mixOklab(a, b, t = 0.5) {
  const lab = ([l, c, h]) => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)]
  const [x, y] = [lab(a), lab(b)]
  const m = x.map((v, i) => v + (y[i] - v) * t)
  const c = Math.hypot(m[1], m[2])
  const h = ((Math.atan2(m[2], m[1]) * 180) / Math.PI + 360) % 360
  return [m[0], c, c < 1e-6 ? a[2] : h]
}
