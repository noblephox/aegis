import type { Metadata, Viewport } from "next"
import { cookies, headers } from "next/headers"
import { CSPProvider } from "@base-ui/react/csp-provider"
import { Inter, JetBrains_Mono } from "next/font/google"

import "./globals.css"
import { TablePrefsProvider } from "@/components/kit/table-prefs-provider"
import { ThemeProvider } from "@/components/theme-provider"
import { Toaster } from "@/components/ui/toast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { COLUMN_PREFS_COOKIE, parseColumnPrefsCookie } from "@/lib/column-prefs"
import { NONCE_HEADER } from "@/lib/csp"
import { filterOrderBeforePaintScript } from "@/lib/filter-order"
import { foldBeforePaintScript } from "@/lib/fold"
import { navInViewBeforePaintScript } from "@/lib/nav-in-view"
import { scrollBeforePaintScript } from "@/lib/scroll-before-paint"
import {
  PAGE_SIZE_COOKIE_SANITY_BOUNDS,
  PAGE_SIZE_PREFS_COOKIE,
  parsePageSizePrefsCookie,
} from "@/lib/page-size-prefs"
import { ashyMeta } from "@/lib/ashy-meta"
import { getAuthConfig } from "@/lib/auth"
import {
  CONTRAST_COOKIE,
  GRAY_COOKIE,
  MODE_COOKIE,
  MODE_SCRIPT,
  THEME_COOKIE,
  isContrastId,
  isGrayId,
  isModeId,
  isThemeId,
  pageBgOf,
  resolveDefaultContrast,
  resolveDefaultGray,
  resolveDefaultMode,
  resolveDefaultTheme,
  schemeOf,
} from "@/lib/themes"
import { MOD_KEY_SCRIPT } from "@/lib/shortcuts"
import { ashyStorageKey, cn } from "@/lib/utils"

// Cyrillic is loaded alongside Latin for international names, logs, and notes.
const fontInter = Inter({
  subsets: ["latin", "cyrillic"],
  axes: ["opsz"],
  style: ["normal", "italic"],
  variable: "--font-inter",
})

const fontJetBrainsMono = JetBrains_Mono({
  subsets: ["latin", "cyrillic"],
  style: ["normal", "italic"],
  variable: "--font-jetbrains-mono",
})

export const metadata: Metadata = {
  title: {
    default: ashyMeta.productName,
    template: `%s · ${ashyMeta.productName}`,
  },
  description: ashyMeta.description,
}

export async function generateViewport(): Promise<Viewport> {
  const cookieStore = await cookies()
  const cookieMode = cookieStore.get(MODE_COOKIE)?.value
  const cookieGray = cookieStore.get(GRAY_COOKIE)?.value
  const cookieContrast = cookieStore.get(CONTRAST_COOKIE)?.value
  const gray = isGrayId(cookieGray) ? cookieGray : resolveDefaultGray(ashyMeta)
  const contrast = isContrastId(cookieContrast)
    ? cookieContrast
    : resolveDefaultContrast(ashyMeta)
  if (isModeId(cookieMode)) {
    return { themeColor: pageBgOf(cookieMode, contrast, gray) }
  }
  const defaultMode = resolveDefaultMode(ashyMeta)
  return {
    themeColor: [
      {
        media: "(prefers-color-scheme: dark)",
        color: pageBgOf("dark", contrast, gray),
      },
      {
        media: "(prefers-color-scheme: light)",
        color: pageBgOf(defaultMode, contrast, gray),
      },
      {
        color: pageBgOf(defaultMode, contrast, gray),
      },
    ],
  }
}

const SIDEBAR_AUTO_FOLD_SCRIPT =
  "(function(){try{var w=window.innerWidth;if(w>=768&&w<1280&&!/(?:^|;\\s*)sidebar_state=false(?:;|$)/.test(document.cookie)){document.documentElement.dataset.sidebarAutoFold='1'}}catch(e){}})()"

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // Per-request CSP nonce for the no-flash scripts and Base UI styles.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined
  const cookieStore = await cookies()
  // Cookie, then the device (MODE_SCRIPT, before first paint), then the default.
  const cookieMode = cookieStore.get(MODE_COOKIE)?.value
  const initialMode = isModeId(cookieMode)
    ? cookieMode
    : resolveDefaultMode(ashyMeta)
  const cookieTheme = cookieStore.get(THEME_COOKIE)?.value
  const initialTheme = isThemeId(cookieTheme)
    ? cookieTheme
    : resolveDefaultTheme(ashyMeta)
  const cookieGray = cookieStore.get(GRAY_COOKIE)?.value
  const initialGray = isGrayId(cookieGray)
    ? cookieGray
    : resolveDefaultGray(ashyMeta)
  const cookieContrast = cookieStore.get(CONTRAST_COOKIE)?.value
  const initialContrast = isContrastId(cookieContrast)
    ? cookieContrast
    : resolveDefaultContrast(ashyMeta)
  const initialColumns = parseColumnPrefsCookie(
    cookieStore.get(COLUMN_PREFS_COOKIE)?.value
  )
  const initialPageSizes = parsePageSizePrefsCookie(
    cookieStore.get(PAGE_SIZE_PREFS_COOKIE)?.value,
    PAGE_SIZE_COOKIE_SANITY_BOUNDS
  )

  return (
    <html
      lang="en"
      data-mode={initialMode}
      data-theme={initialTheme}
      data-gray={initialGray}
      data-contrast={initialContrast}
      suppressHydrationWarning
      className={cn(
        schemeOf(initialMode),
        "antialiased",
        fontInter.variable,
        fontJetBrainsMono.variable,
        "font-sans"
      )}
    >
      <head>
        {/* A first visit on a device set to dark: Dark before first paint. Not
            in the body: a slow line paints that before a script in it runs. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: MODE_SCRIPT }}
        />
      </head>
      <body>
        {/* Marks narrow-desktop viewports (768..1279px) before first paint so
            auto-collapsing sidebars start at rail width and foldBeforePaint
            measures against the real content column width. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: SIDEBAR_AUTO_FOLD_SCRIPT }}
        />
        {/* The palette's key hint says Ctrl off a Mac
            (components/kit/command-palette.tsx), so Search never moves. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: MOD_KEY_SCRIPT }}
        />
        {/* Folds server-rendered chip lists before their first paint
            (components/kit/overflow-list.tsx), so they never collapse
            when the scripts arrive. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: foldBeforePaintScript() }}
        />
        {/* Keeps a FilterBar's Reset on the first row from the first paint
            (components/kit/filter-bar.tsx), so it never starts on row 2 and
            jumps up when the scripts arrive. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: filterOrderBeforePaintScript() }}
        />
        {/* A long sidebar is first painted with the current item in view
            (components/kit/shell-nav.tsx). */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: navInViewBeforePaintScript() }}
        />
        {/* Back that loads a new document: the page is first painted where it
            was left (components/kit/nav-trail.tsx keeps the places). */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: scrollBeforePaintScript(ashyStorageKey("scroll")),
          }}
        />
        <CSPProvider nonce={nonce}>
          <ThemeProvider
            initialMode={initialMode}
            initialTheme={initialTheme}
            initialGray={initialGray}
            initialContrast={initialContrast}
            cookieScope={getAuthConfig().scope}
          >
            <TablePrefsProvider
              initialColumns={initialColumns}
              initialPageSizes={initialPageSizes}
            >
              <TooltipProvider>
                <Toaster>{children}</Toaster>
              </TooltipProvider>
            </TablePrefsProvider>
          </ThemeProvider>
        </CSPProvider>
      </body>
    </html>
  )
}
