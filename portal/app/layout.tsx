import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { Inter, JetBrains_Mono } from "next/font/google";

import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NONCE_HEADER } from "@/lib/csp";
import { ashyMeta } from "@/lib/ashy-meta";
import { getAuthConfig } from "@/lib/auth";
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
} from "@/lib/themes";
import { cn } from "@/lib/utils";

// Cyrillic is loaded alongside Latin for international names, logs, and notes.
const fontInter = Inter({
  subsets: ["latin", "cyrillic"],
  axes: ["opsz"],
  style: ["normal", "italic"],
  variable: "--font-inter",
});

const fontJetBrainsMono = JetBrains_Mono({
  subsets: ["latin", "cyrillic"],
  style: ["normal", "italic"],
  variable: "--font-jetbrains-mono",
});

export const metadata: Metadata = {
  title: {
    default: ashyMeta.productName,
    template: `%s · ${ashyMeta.productName}`,
  },
  description: ashyMeta.description,
};

export async function generateViewport(): Promise<Viewport> {
  const cookieStore = await cookies();
  const cookieMode = cookieStore.get(MODE_COOKIE)?.value;
  const cookieGray = cookieStore.get(GRAY_COOKIE)?.value;
  const cookieContrast = cookieStore.get(CONTRAST_COOKIE)?.value;
  const gray = isGrayId(cookieGray) ? cookieGray : resolveDefaultGray(ashyMeta);
  const contrast = isContrastId(cookieContrast)
    ? cookieContrast
    : resolveDefaultContrast(ashyMeta);
  if (isModeId(cookieMode)) {
    return { themeColor: pageBgOf(cookieMode, contrast, gray) };
  }
  const defaultMode = resolveDefaultMode(ashyMeta);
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
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Per-request CSP nonce for the no-flash scripts and Base UI styles.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  const cookieStore = await cookies();
  // Cookie, then the device (MODE_SCRIPT, before first paint), then the default.
  const cookieMode = cookieStore.get(MODE_COOKIE)?.value;
  const initialMode = isModeId(cookieMode)
    ? cookieMode
    : resolveDefaultMode(ashyMeta);
  const cookieTheme = cookieStore.get(THEME_COOKIE)?.value;
  const initialTheme = isThemeId(cookieTheme)
    ? cookieTheme
    : resolveDefaultTheme(ashyMeta);
  const cookieGray = cookieStore.get(GRAY_COOKIE)?.value;
  const initialGray = isGrayId(cookieGray)
    ? cookieGray
    : resolveDefaultGray(ashyMeta);
  const cookieContrast = cookieStore.get(CONTRAST_COOKIE)?.value;
  const initialContrast = isContrastId(cookieContrast)
    ? cookieContrast
    : resolveDefaultContrast(ashyMeta);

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
        "font-sans",
      )}
    >
      <head>
        {/* A first visit on a device set to dark: Dark before first paint. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: MODE_SCRIPT }}
        />
      </head>
      <body>
        <CSPProvider nonce={nonce}>
          <ThemeProvider
            initialMode={initialMode}
            initialTheme={initialTheme}
            initialGray={initialGray}
            initialContrast={initialContrast}
            cookieScope={getAuthConfig().scope}
          >
            <TooltipProvider>
              <Toaster>{children}</Toaster>
            </TooltipProvider>
          </ThemeProvider>
        </CSPProvider>
      </body>
    </html>
  );
}
