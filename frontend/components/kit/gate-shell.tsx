"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

import type { ProductIcon } from "@/components/kit/app-shell"
import { ThemeSwitcher } from "@/components/kit/theme-switcher"

/**
 * Centered brand-above-card gate layout matching `LoginScreen` proportions,
 * landmark semantics (`<main id="main" tabIndex={-1}>` + `<h1>`), and
 * adaptive theme-friendly brand framing.
 */
export function GateShell({
  product,
  subtitle,
  logo,
  icon: Icon,
  children,
}: {
  product: string
  subtitle?: string
  logo?: string
  icon?: ProductIcon
  children: React.ReactNode
}) {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-12 outline-none"
    >
      <div className="absolute top-3 right-3">
        <ThemeSwitcher />
      </div>

      <div className="grid w-full max-w-sm gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          {logo ? (
            /* eslint-disable-next-line @next/next/no-img-element -- static local SVG brand mark */
            <img
              src={logo}
              alt=""
              aria-hidden
              className="size-15 object-contain"
            />
          ) : (
            <span className="flex size-15 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
              {Icon ? (
                <Icon className="size-7" aria-hidden />
              ) : (
                <KeyRoundIcon className="size-7" aria-hidden />
              )}
            </span>
          )}
          <div className="flex flex-col gap-1">
            <h1
              translate="no"
              className="font-heading text-xl font-semibold tracking-tight text-foreground"
            >
              {product}
            </h1>
            {subtitle ? (
              <p className="text-sm text-pretty text-muted-foreground">
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>

        {children}
      </div>
    </main>
  )
}
