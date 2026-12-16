"use client"

import * as React from "react"

import { isTypingTarget } from "@/lib/shortcuts"
import {
  CONTRAST_COOKIE,
  CONTRAST_STORAGE_KEY,
  CONTRASTS,
  DEFAULT_CONTRAST,
  DEFAULT_GRAY,
  DEFAULT_THEME,
  GRAY_COOKIE,
  GRAY_STORAGE_KEY,
  GRAYS,
  DEFAULT_MODE,
  LIGHT_MODE_STORAGE_KEY,
  MODE_COOKIE,
  MODE_STORAGE_KEY,
  MODES,
  THEME_COOKIE,
  THEME_STORAGE_KEY,
  THEMES,
  isContrastId,
  isGrayId,
  isModeId,
  isThemeId,
  schemeOf,
  type ColorMode,
  type ContrastId,
  type ContrastMeta,
  type GrayId,
  type GrayMeta,
  type ModeId,
  type ThemeId,
  type ThemeMeta,
} from "@/lib/themes"

type ColorThemeContextValue = {
  /** Light, Dual (a coloured page, a night sidebar) or Dark (`data-mode`). */
  mode: ModeId
  setMode: (mode: ModeId) => void
  modes: typeof MODES
  /** What the colours follow: "light" for Light and Dual. */
  scheme: ColorMode
  /** What `D` does: Dark, or back to the light mode last used. */
  toggleDark: () => void
  colorTheme: ThemeId
  setColorTheme: (theme: ThemeId) => void
  themes: readonly ThemeMeta[]
  /** The neutral scale every surface and text colour comes from (`data-gray`). */
  colorGray: GrayId
  setColorGray: (gray: GrayId) => void
  grays: readonly GrayMeta[]
  /** Contrast of texts and outlines, and how much tint (`data-contrast`). */
  colorContrast: ContrastId
  setColorContrast: (contrast: ContrastId) => void
  contrasts: readonly ContrastMeta[]
}

const ColorThemeContext = React.createContext<ColorThemeContextValue>({
  mode: DEFAULT_MODE,
  setMode: () => {},
  modes: MODES,
  scheme: schemeOf(DEFAULT_MODE),
  toggleDark: () => {},
  colorTheme: DEFAULT_THEME,
  setColorTheme: () => {},
  themes: THEMES,
  colorGray: DEFAULT_GRAY,
  setColorGray: () => {},
  grays: GRAYS,
  colorContrast: DEFAULT_CONTRAST,
  setColorContrast: () => {},
  contrasts: CONTRASTS,
})

function writeCookie(name: string, value: string) {
  try {
    const secure = window.location.protocol === "https:" ? "; Secure" : ""
    document.cookie = `${name}=${value}; path=/; max-age=31536000; SameSite=Lax${secure}`
  } catch {
    // Ignore cookie errors in restricted contexts.
  }
}

let switchFrame1 = 0
let switchFrame2 = 0

/**
 * Applies a theme or color-mode change atomically on one frame: suppresses all
 * CSS transitions (`[data-theme-switching]`), runs `apply`, forces a style
 * flush while transitions are disabled, and lifts suppression after two rAFs.
 */
function withInstantThemeSwitch(apply: () => void) {
  if (typeof document === "undefined") {
    apply()
    return
  }
  const root = document.documentElement
  window.cancelAnimationFrame(switchFrame1)
  window.cancelAnimationFrame(switchFrame2)
  root.dataset.themeSwitching = ""
  apply()
  // Flush styles while transitions are suppressed to avoid partial-frame flashes.
  void window.getComputedStyle(root).opacity
  switchFrame1 = window.requestAnimationFrame(() => {
    switchFrame2 = window.requestAnimationFrame(() => {
      delete root.dataset.themeSwitching
    })
  })
}

function applyMode(mode: ModeId) {
  withInstantThemeSwitch(() => {
    const root = document.documentElement
    root.classList.remove("light", "dark")
    root.classList.add(schemeOf(mode))
    root.dataset.mode = mode
  })
  modeListeners.forEach((listener) => listener())
}

function store(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore storage errors in private browsing.
  }
}

/** Read off <html>: the script before first paint may have changed the mode
 *  the server sent, and every switch goes through `applyMode`. */
const modeListeners = new Set<() => void>()
function subscribeMode(onChange: () => void) {
  modeListeners.add(onChange)
  return () => {
    modeListeners.delete(onChange)
  }
}

function applyThemeAttribute(theme: ThemeId) {
  withInstantThemeSwitch(() => {
    document.documentElement.dataset.theme = theme
  })
}

function applyGrayAttribute(gray: GrayId) {
  withInstantThemeSwitch(() => {
    document.documentElement.dataset.gray = gray
  })
}

function applyContrastAttribute(contrast: ContrastId) {
  withInstantThemeSwitch(() => {
    document.documentElement.dataset.contrast = contrast
  })
}

function syncBrowserThemeColor() {
  if (typeof document === "undefined") return
  const bg = window.getComputedStyle(document.body).backgroundColor
  if (!bg) return
  // The first tag whose media matches wins, so every one gets the colour: the
  // server's two follow the device, not the mode that was picked.
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]'
  ))
    meta.content = bg
}

export type ThemeProviderProps = {
  children: React.ReactNode
  initialMode?: ModeId
  initialTheme?: ThemeId
  initialGray?: GrayId
  initialContrast?: ContrastId
}

function ThemeProvider({
  children,
  initialMode = DEFAULT_MODE,
  initialTheme = DEFAULT_THEME,
  initialGray = DEFAULT_GRAY,
  initialContrast = DEFAULT_CONTRAST,
}: ThemeProviderProps) {
  const mode = React.useSyncExternalStore(
    subscribeMode,
    () => {
      const current = document.documentElement.dataset.mode
      return isModeId(current) ? current : initialMode
    },
    () => initialMode
  )
  const setMode = React.useCallback((next: ModeId) => {
    applyMode(next)
    writeCookie(MODE_COOKIE, next)
    store(MODE_STORAGE_KEY, next)
    if (next !== "dark") store(LIGHT_MODE_STORAGE_KEY, next)
  }, [])
  const toggleDark = React.useCallback(() => {
    if (mode !== "dark") {
      store(LIGHT_MODE_STORAGE_KEY, mode)
      setMode("dark")
      return
    }
    let back: string | null = null
    try {
      back = window.localStorage.getItem(LIGHT_MODE_STORAGE_KEY)
    } catch {
      // Ignore storage errors in private browsing.
    }
    setMode(
      isModeId(back) && back !== "dark"
        ? back
        : initialMode !== "dark"
          ? initialMode
          : DEFAULT_MODE
    )
  }, [mode, setMode, initialMode])

  const [colorTheme, setColorThemeState] = React.useState<ThemeId>(initialTheme)
  const [colorGray, setColorGrayState] = React.useState<GrayId>(initialGray)
  const [colorContrast, setColorContrastState] =
    React.useState<ContrastId>(initialContrast)

  const setColorTheme = React.useCallback((next: ThemeId) => {
    setColorThemeState(next)
    applyThemeAttribute(next)
    writeCookie(THEME_COOKIE, next)
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [])

  const setColorGray = React.useCallback((next: GrayId) => {
    setColorGrayState(next)
    applyGrayAttribute(next)
    writeCookie(GRAY_COOKIE, next)
    try {
      window.localStorage.setItem(GRAY_STORAGE_KEY, next)
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [])

  const setColorContrast = React.useCallback((next: ContrastId) => {
    setColorContrastState(next)
    applyContrastAttribute(next)
    writeCookie(CONTRAST_COOKIE, next)
    try {
      window.localStorage.setItem(CONTRAST_STORAGE_KEY, next)
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [])

  React.useEffect(() => {
    if (document.documentElement.dataset.contrast !== colorContrast) {
      document.documentElement.dataset.contrast = colorContrast
    }
  }, [colorContrast])

  React.useEffect(() => {
    if (document.documentElement.dataset.gray !== colorGray) {
      document.documentElement.dataset.gray = colorGray
    }
  }, [colorGray])

  React.useEffect(() => {
    if (document.documentElement.dataset.theme !== colorTheme) {
      document.documentElement.dataset.theme = colorTheme
    }
  }, [colorTheme])

  React.useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === MODE_STORAGE_KEY && isModeId(event.newValue)) {
        applyMode(event.newValue)
        writeCookie(MODE_COOKIE, event.newValue)
      }
      if (event.key === THEME_STORAGE_KEY && isThemeId(event.newValue)) {
        const nextTheme = event.newValue
        setColorThemeState(nextTheme)
        applyThemeAttribute(nextTheme)
        writeCookie(THEME_COOKIE, nextTheme)
      }
      if (event.key === GRAY_STORAGE_KEY && isGrayId(event.newValue)) {
        const nextGray = event.newValue
        setColorGrayState(nextGray)
        applyGrayAttribute(nextGray)
        writeCookie(GRAY_COOKIE, nextGray)
      }
      if (event.key === CONTRAST_STORAGE_KEY && isContrastId(event.newValue)) {
        const nextContrast = event.newValue
        setColorContrastState(nextContrast)
        applyContrastAttribute(nextContrast)
        writeCookie(CONTRAST_COOKIE, nextContrast)
      }
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])

  const contextValue = React.useMemo<ColorThemeContextValue>(
    () => ({
      mode,
      setMode,
      modes: MODES,
      scheme: schemeOf(mode),
      toggleDark,
      colorTheme,
      setColorTheme,
      themes: THEMES,
      colorGray,
      setColorGray,
      grays: GRAYS,
      colorContrast,
      setColorContrast,
      contrasts: CONTRASTS,
    }),
    [
      mode,
      setMode,
      toggleDark,
      colorTheme,
      setColorTheme,
      colorGray,
      setColorGray,
      colorContrast,
      setColorContrast,
    ]
  )

  return (
    <ColorThemeContext.Provider value={contextValue}>
      <ThemeEffects />
      {children}
    </ColorThemeContext.Provider>
  )
}

function ThemeEffects() {
  const { mode, toggleDark, colorTheme, colorGray, colorContrast } =
    useColorTheme()

  // Keep browser chrome theme-color aligned with mode and accent changes.
  React.useEffect(() => {
    const frame = requestAnimationFrame(syncBrowserThemeColor)
    return () => cancelAnimationFrame(frame)
  }, [mode, colorTheme, colorGray, colorContrast])

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() !== "d") return
      if (isTypingTarget(event.target)) return
      toggleDark()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [toggleDark])

  return null
}

function useColorTheme(): ColorThemeContextValue {
  return React.useContext(ColorThemeContext)
}

export { ThemeProvider, useColorTheme, withInstantThemeSwitch }
