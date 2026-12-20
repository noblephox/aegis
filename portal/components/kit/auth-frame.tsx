import * as React from "react";

import { ThemeSwitcher } from "@/components/kit/theme-switcher";
import { kitConfig } from "@/kit.config";

/**
 * The SSO portal page frame, matching <LoginScreen>: theme switcher in the
 * corner, the product's mark and name above a narrow column.
 */
export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-12">
      <div className="absolute top-3 right-3">
        <ThemeSwitcher />
      </div>
      <div className="grid w-full max-w-sm gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- static local SVG brand mark */}
          <img
            src={kitConfig.logo}
            alt=""
            aria-hidden
            className="size-15 object-contain"
          />
          <h1
            translate="no"
            className="font-heading text-xl font-semibold tracking-tight text-foreground"
          >
            {kitConfig.productName}
          </h1>
        </div>
        {children}
      </div>
    </main>
  );
}
