/*
 * Theme axes and their metadata. The colours themselves are generated:
 * scripts/palette/spec.mjs -> app/themes.css + lib/palette.generated.ts
 * (`npm run palette`), under the rules in docs/COLOR.md.
 *
 *   data-mode      light, dark (MODES), with the .light or .dark class
 *   data-theme     accent (THEMES)
 *   data-gray      base, the neutral tint (GRAYS)
 *   data-contrast  level, contrast of texts and outlines, and the tint (CONTRASTS)
 */
import {
  ACCENT_DATA,
  ACCENT_IDS,
  BASE_DATA,
  BASE_IDS,
  DEFAULT_ACCENT,
  DEFAULT_BASE,
  DEFAULT_LEVEL,
  LEVEL_DATA,
  LEVEL_IDS,
  PAGE_BG,
  PAIRING,
} from "@/lib/palette.generated"

export type ColorMode = "light" | "dark"

/* ── Modes (`data-mode`) ── */
/**
 * Light: an airy tinted page and white cards beside the base's dark night
 * sidebar. Dark: all dark. `scheme` is the class the colours hang on.
 */
export const MODES = [
  { id: "light", label: "Light", scheme: "light" },
  { id: "dark", label: "Dark", scheme: "dark" },
] as const
export type ModeId = (typeof MODES)[number]["id"]
export const DEFAULT_MODE: ModeId = "light"
export const MODE_COOKIE = "ashy_mode"
export const MODE_STORAGE_KEY = "ashy:mode"

export function isModeId(value: string | null | undefined): value is ModeId {
  return MODES.some((mode) => mode.id === value)
}

/** The colour scheme of a mode. */
export function schemeOf(mode: ModeId): ColorMode {
  return mode === "dark" ? "dark" : "light"
}

export function resolveDefaultMode(meta: { defaultMode?: string }): ModeId {
  return isModeId(meta.defaultMode) ? meta.defaultMode : DEFAULT_MODE
}

/** Page background hex for SSR viewport `themeColor` and pre-paint sync. */
export function pageBgOf(
  mode: ModeId,
  contrast: ContrastId,
  gray: GrayId
): string {
  return PAGE_BG[mode][contrast][gray]
}

/**
 * Runs before first paint on a visit with no mode cookie: a device set to
 * dark gets Dark; anything else keeps the default the server painted.
 * Also updates `<meta name="theme-color">` immediately so browser chrome does
 * not flash until React hydrates.
 */
export const MODE_SCRIPT = `(function(){try{if(/(?:^|;\\s*)ashy_mode=(?:light|dark)(?:;|$)/.test(document.cookie))return;if(window.matchMedia('(prefers-color-scheme: dark)').matches){var r=document.documentElement;r.classList.remove('light');r.classList.add('dark');r.dataset.mode='dark';var p=${JSON.stringify(PAGE_BG.dark)};var c=(p[r.dataset.contrast]||p.balanced)[r.dataset.gray||'graphite'];if(c){document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute('content',c);m.removeAttribute('media')})}}}catch(e){}})()`

/** A swatch fill and the ink drawn on it, per mode and contrast level. */
type Swatches = {
  readonly [M in ColorMode]: {
    readonly [L in ContrastId]: { readonly fill: string; readonly ink: string }
  }
}

/* ── Accents (`data-theme`) ── */
export const THEME_IDS = ACCENT_IDS
export type ThemeId = (typeof THEME_IDS)[number]

export interface ThemeMeta {
  readonly id: ThemeId
  readonly label: string
  readonly description: string
  /** The button fill and its ink, at the default contrast level. */
  readonly swatch: {
    readonly light: string
    readonly dark: string
    readonly inkLight: string
    readonly inkDark: string
  }
  readonly swatches: Swatches
}

export const DEFAULT_THEME: ThemeId = DEFAULT_ACCENT
export const THEME_COOKIE = "ashy_theme"
export const THEME_STORAGE_KEY = "ashy:theme"

export const THEMES: readonly ThemeMeta[] = ACCENT_DATA.map((a) => ({
  id: a.id,
  label: a.label,
  description: a.description,
  swatch: {
    light: a.swatch.light[DEFAULT_LEVEL].fill,
    dark: a.swatch.dark[DEFAULT_LEVEL].fill,
    inkLight: a.swatch.light[DEFAULT_LEVEL].ink,
    inkDark: a.swatch.dark[DEFAULT_LEVEL].ink,
  },
  swatches: a.swatch,
}))

const THEME_SET = new Set<string>(THEME_IDS)

export function isThemeId(value: string | null | undefined): value is ThemeId {
  return typeof value === "string" && THEME_SET.has(value)
}

export function getThemeMeta(id: ThemeId): ThemeMeta {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0]
}

export function resolveDefaultTheme(meta: { defaultTheme?: string }): ThemeId {
  return isThemeId(meta.defaultTheme) ? meta.defaultTheme : DEFAULT_THEME
}

/* ── Bases (`data-gray`): the hue of the neutral tint ── */
export const GRAY_IDS = BASE_IDS
export type GrayId = (typeof GRAY_IDS)[number]

export interface GrayMeta {
  readonly id: GrayId
  readonly label: string
  readonly description: string
  /** The base's hue, far stronger than its tint. */
  readonly swatch: { readonly light: string; readonly dark: string }
  readonly swatches: Swatches
}

export const DEFAULT_GRAY: GrayId = DEFAULT_BASE
export const GRAY_COOKIE = "ashy_gray"
export const GRAY_STORAGE_KEY = "ashy:gray"

export const GRAYS: readonly GrayMeta[] = BASE_DATA.map((b) => ({
  id: b.id,
  label: b.label,
  description: b.description,
  swatch: {
    light: b.swatch.light[DEFAULT_LEVEL].fill,
    dark: b.swatch.dark[DEFAULT_LEVEL].fill,
  },
  swatches: b.swatch,
}))

const GRAY_SET = new Set<string>(GRAY_IDS)

export function isGrayId(value: string | null | undefined): value is GrayId {
  return typeof value === "string" && GRAY_SET.has(value)
}

export function getGrayMeta(id: GrayId): GrayMeta {
  return GRAYS.find((gray) => gray.id === id) ?? GRAYS[0]
}

export function resolveDefaultGray(meta: { defaultGray?: string }): GrayId {
  return isGrayId(meta.defaultGray) ? meta.defaultGray : DEFAULT_GRAY
}

/* ── Contrast levels (`data-contrast`) ── */
export const CONTRAST_IDS = LEVEL_IDS
export type ContrastId = (typeof CONTRAST_IDS)[number]

export interface ContrastMeta {
  readonly id: ContrastId
  readonly label: string
  readonly description: string
}

export const DEFAULT_CONTRAST: ContrastId = DEFAULT_LEVEL
export const CONTRAST_COOKIE = "ashy_contrast"
export const CONTRAST_STORAGE_KEY = "ashy:contrast"

export const CONTRASTS: readonly ContrastMeta[] = LEVEL_DATA

const CONTRAST_SET = new Set<string>(CONTRAST_IDS)

export function isContrastId(
  value: string | null | undefined
): value is ContrastId {
  return typeof value === "string" && CONTRAST_SET.has(value)
}

export function getContrastMeta(id: ContrastId): ContrastMeta {
  return CONTRASTS.find((level) => level.id === id) ?? CONTRASTS[0]
}

export function resolveDefaultContrast(meta: {
  defaultContrast?: string
}): ContrastId {
  return isContrastId(meta.defaultContrast)
    ? meta.defaultContrast
    : DEFAULT_CONTRAST
}

/* ── Bases x accents ── */
export type Pairing = "recommended" | "ok" | "avoid"

/** How well an accent goes with a base (docs/COLOR.md, "Bases x accents"). */
export function pairingOf(gray: GrayId, theme: ThemeId): Pairing {
  return PAIRING[gray][theme]
}
