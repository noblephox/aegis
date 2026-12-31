"use client"

import * as React from "react"

import {
  createValueStore,
  useStoredValue,
  useValueStore,
} from "@/hooks/use-value-store"
import {
  hasOpenModalOverlay,
  isTypingTarget,
  markModKey,
} from "@/lib/shortcuts"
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
  pageBgOf,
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
import {
  readThemeCookie,
  shareThemeCookies,
  writeThemeCookie,
} from "@/lib/theme-cookie"

type ColorThemeContextValue = {
  /** Light (with the base's dark night sidebar) or Dark (`data-mode`). */
  mode: ModeId
  setMode: (mode: ModeId) => void
  modes: typeof MODES
  /** What the colours follow: "light" or "dark". */
  scheme: ColorMode
  /** What `D` does: flips between Light and Dark. */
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

const NO_PROVIDER: ColorThemeContextValue = {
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
}

/** A store, not the value: a dark device turns the mode before the page under
 *  the provider is hydrated (hooks/use-value-store.ts). */
const ColorThemeContext = React.createContext(createValueStore(NO_PROVIDER))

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

function syncBrowserThemeColor(
  mode: ModeId,
  contrast: ContrastId,
  gray: GrayId
) {
  if (typeof document === "undefined") return
  const bg = pageBgOf(mode, contrast, gray)
  if (!bg) return
  // Once a mode is resolved on the client, every tag takes the exact hex
  // without stale prefers-color-scheme media queries.
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]'
  )) {
    meta.content = bg
    meta.removeAttribute("media")
  }
}

export type ThemeProviderProps = {
  children: React.ReactNode
  initialMode?: ModeId
  initialTheme?: ThemeId
  initialGray?: GrayId
  initialContrast?: ContrastId
  /** Domain the theme is shared on (`AUTH_SCOPE`); default: the parent domain. */
  cookieScope?: string
}

function ThemeProvider({
  children,
  initialMode = DEFAULT_MODE,
  initialTheme = DEFAULT_THEME,
  initialGray = DEFAULT_GRAY,
  initialContrast = DEFAULT_CONTRAST,
  cookieScope,
}: ThemeProviderProps) {
  const writeCookie = React.useCallback(
    (name: string, value: string) => writeThemeCookie(name, value, cookieScope),
    [cookieScope]
  )
  const readMode = React.useCallback(() => {
    const current = document.documentElement.dataset.mode
    return isModeId(current) ? current : initialMode
  }, [initialMode])
  const mode = React.useSyncExternalStore(
    subscribeMode,
    readMode,
    () => initialMode
  )
  const setMode = React.useCallback((next: ModeId) => {
    applyMode(next)
    writeCookie(MODE_COOKIE, next)
    store(MODE_STORAGE_KEY, next)
  }, [writeCookie])
  const toggleDark = React.useCallback(() => {
    setMode(readMode() === "dark" ? "light" : "dark")
  }, [readMode, setMode])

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
  }, [writeCookie])

  const setColorGray = React.useCallback((next: GrayId) => {
    setColorGrayState(next)
    applyGrayAttribute(next)
    writeCookie(GRAY_COOKIE, next)
    try {
      window.localStorage.setItem(GRAY_STORAGE_KEY, next)
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [writeCookie])

  const setColorContrast = React.useCallback((next: ContrastId) => {
    setColorContrastState(next)
    applyContrastAttribute(next)
    writeCookie(CONTRAST_COOKIE, next)
    try {
      window.localStorage.setItem(CONTRAST_STORAGE_KEY, next)
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [writeCookie])

  // A page that failed or was not found draws <html> again, as the server sent
  // it: what the scripts before the first paint put there is gone.
  React.useLayoutEffect(() => {
    markModKey()
    if (isModeId(readThemeCookie(MODE_COOKIE))) return
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches
    if (dark && document.documentElement.dataset.mode !== "dark")
      applyMode("dark")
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
  }, [writeCookie])

  // Panels on sibling subdomains share the cookies but not `storage` events:
  // take over a theme picked in another one when this tab is looked at again.
  React.useEffect(() => {
    function syncFromCookies() {
      if (document.visibilityState === "hidden") return
      const root = document.documentElement
      const nextMode = readThemeCookie(MODE_COOKIE)
      if (isModeId(nextMode) && nextMode !== root.dataset.mode) {
        applyMode(nextMode)
      }
      const nextTheme = readThemeCookie(THEME_COOKIE)
      if (isThemeId(nextTheme) && nextTheme !== root.dataset.theme) {
        setColorThemeState(nextTheme)
        applyThemeAttribute(nextTheme)
      }
      const nextGray = readThemeCookie(GRAY_COOKIE)
      if (isGrayId(nextGray) && nextGray !== root.dataset.gray) {
        setColorGrayState(nextGray)
        applyGrayAttribute(nextGray)
      }
      const nextContrast = readThemeCookie(CONTRAST_COOKIE)
      if (isContrastId(nextContrast) && nextContrast !== root.dataset.contrast) {
        setColorContrastState(nextContrast)
        applyContrastAttribute(nextContrast)
      }
    }
    if (shareThemeCookies(cookieScope)) syncFromCookies()
    window.addEventListener("focus", syncFromCookies)
    document.addEventListener("visibilitychange", syncFromCookies)
    return () => {
      window.removeEventListener("focus", syncFromCookies)
      document.removeEventListener("visibilitychange", syncFromCookies)
    }
  }, [cookieScope])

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

  const valueStore = useValueStore(contextValue)

  return (
    <ColorThemeContext.Provider value={valueStore}>
      <ThemeEffects />
      {children}
    </ColorThemeContext.Provider>
  )
}

function ThemeEffects() {
  const { mode, toggleDark, colorGray, colorContrast } = useColorTheme()

  // Keep browser chrome theme-color aligned with mode, contrast, and base changes.
  React.useEffect(() => {
    const frame = requestAnimationFrame(() =>
      syncBrowserThemeColor(mode, colorContrast, colorGray)
    )
    return () => cancelAnimationFrame(frame)
  }, [mode, colorGray, colorContrast])

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== "d") return
      if (hasOpenModalOverlay()) return
      if (isTypingTarget(event.target)) return
      toggleDark()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [toggleDark])

  return null
}

function useColorTheme(): ColorThemeContextValue {
  return useStoredValue(React.useContext(ColorThemeContext))
}

export { ThemeProvider, useColorTheme, withInstantThemeSwitch }
