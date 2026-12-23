"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import {
  AlertCircleIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  KeyRoundIcon,
} from "lucide-react"

import type { ProductIcon } from "@/components/kit/app-shell"
import { ThemeSwitcher } from "@/components/kit/theme-switcher"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { ApiError } from "@/lib/api"
import {
  DEFAULT_LOGIN_ENDPOINT,
  returnHostOf,
  safeReturnUrl,
  submitLogin,
} from "@/lib/auth"

export type LoginCredentials = {
  username: string
  password: string
}

/**
 * Centered brand-above-card login screen for upstream `proxy` and scoped SSO
 * (`*.domain.com`) deployments. Ashy owns only the presentation and form submit;
 * verification and cookie issuance live in the upstream auth proxy.
 */
export function LoginScreen({
  product,
  logo,
  icon: Icon,
  next,
  fallback = "/",
  scope,
  endpoint = DEFAULT_LOGIN_ENDPOINT,
  allowCrossOrigin = false,
  onSubmit,
  notice,
  defaultUsername = "",
  usernamePlaceholder = "Username",
  passwordPlaceholder = "Enter password",
  submitLabel = "Sign in",
}: {
  /** Product or SSO portal name displayed under the brand mark. */
  product: string
  /** Brand artwork URL (e.g. `"/logo.svg"`), rendered at 60px (`size-15`). */
  logo?: string
  /** Fallback product icon when no `logo` URL is configured. */
  icon?: ProductIcon
  /** Raw `?next=` query parameter; validated via `safeReturnUrl`. */
  next?: string | null
  /** Default destination when `next` is absent or invalid. */
  fallback?: string
  /** Optional parent cookie scope (e.g. `".domain.com"`) for SSO return-URL validation. */
  scope?: string
  /** Upstream login endpoint for `POST { username, password }` (default `"/_auth/login"`). */
  endpoint?: string
  /** Allow calling an absolute cross-origin `https://` `endpoint` (default `false`). */
  allowCrossOrigin?: boolean
  /**
   * Optional custom submit handler (e.g. demo or custom client flow). When
   * omitted, posts JSON to `endpoint` via `submitLogin` and navigates to the
   * validated return URL.
   */
  onSubmit?: (credentials: LoginCredentials, target: string) => Promise<void> | void
  /** Optional informational banner above the form (e.g. session expired). */
  notice?: { title: string; description?: string } | null
  defaultUsername?: string
  usernamePlaceholder?: string
  passwordPlaceholder?: string
  submitLabel?: string
}) {
  const id = React.useId()
  const [showPassword, setShowPassword] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<{
    title: string
    description?: string
    variant: "destructive" | "warn"
  } | null>(null)

  const pathname = usePathname()
  const currentPathname =
    pathname ??
    (typeof window !== "undefined" ? window.location.pathname : undefined)

  const destination = React.useMemo(() => {
    const resolved = safeReturnUrl(next, {
      fallback,
      scope,
      avoidPathname: currentPathname,
    })
    if (typeof window === "undefined") return resolved
    const activePathname = pathname ?? window.location.pathname
    const norm = (value: string) => value.replace(/\/+$/, "") || "/"
    try {
      const parsed = new URL(resolved, window.location.origin)
      if (
        parsed.origin === window.location.origin &&
        norm(parsed.pathname) === norm(activePathname)
      ) {
        return fallback
      }
    } catch {
      return fallback
    }
    return resolved
  }, [next, fallback, scope, currentPathname, pathname])
  const returnHost = React.useMemo(
    () => returnHostOf(destination),
    [destination]
  )

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    // Read from the fields, not from state: they may be filled before hydration.
    const data = new FormData(event.currentTarget)
    const credentials = {
      username: String(data.get("username") ?? "").trim(),
      password: String(data.get("password") ?? ""),
    }
    if (!onSubmit && (!credentials.username || !credentials.password)) {
      setError({
        title: "Enter your credentials",
        description: "Both username and password are required.",
        variant: "destructive",
      })
      return
    }
    setError(null)
    setShowPassword(false)
    setBusy(true)
    try {
      if (onSubmit) {
        await onSubmit(credentials, destination)
      } else {
        await submitLogin(credentials, endpoint, { allowCrossOrigin })
        window.location.replace(destination)
      }
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (caught.status === 429) {
          setError({
            title: "Too many attempts",
            description: caught.message,
            variant: "warn",
          })
        } else {
          setError({
            title:
              caught.status === 401 ? "Invalid credentials" : "Sign-in failed",
            description: caught.message,
            variant: "destructive",
          })
        }
      } else {
        setError({
          title: "Sign-in failed",
          description: "Something went wrong. Try again.",
          variant: "destructive",
        })
      }
      // Only stop the submitting animation on failure; on success keep it
      // running cleanly until the redirect unmounts the login screen.
      setBusy(false)
    }
  }

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-12">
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
          <h1
            translate="no"
            className="font-heading text-xl font-semibold tracking-tight text-foreground"
          >
            {product}
          </h1>
        </div>

        <Card>
          <CardContent>
            {/* "dialog" sends nothing: before hydration, Enter would put the password in the URL. */}
            <form
              method="dialog"
              onSubmit={handleSubmit}
              className="grid gap-4"
            >
              {error ? (
                <Alert variant={error.variant}>
                  <AlertCircleIcon aria-hidden />
                  <AlertTitle>{error.title}</AlertTitle>
                  {error.description ? (
                    <AlertDescription>{error.description}</AlertDescription>
                  ) : null}
                </Alert>
              ) : notice ? (
                <Alert variant="info">
                  <KeyRoundIcon aria-hidden />
                  <AlertTitle>{notice.title}</AlertTitle>
                  {notice.description ? (
                    <AlertDescription>{notice.description}</AlertDescription>
                  ) : null}
                </Alert>
              ) : null}

              <Field>
                <FieldLabel htmlFor={`${id}-username`}>Username</FieldLabel>
                <Input
                  id={`${id}-username`}
                  name="username"
                  type="text"
                  defaultValue={defaultUsername}
                  disabled={busy}
                  aria-invalid={error?.variant === "destructive" || undefined}
                  autoComplete="username"
                  autoFocus
                  placeholder={usernamePlaceholder}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id={`${id}-password`}
                    name="password"
                    type={showPassword ? "text" : "password"}
                    disabled={busy}
                    aria-invalid={error?.variant === "destructive" || undefined}
                    autoComplete="current-password"
                    placeholder={passwordPlaceholder}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                      onClick={() => setShowPassword((cur) => !cur)}
                    >
                      {showPassword ? (
                        <EyeOffIcon aria-hidden />
                      ) : (
                        <EyeIcon aria-hidden />
                      )}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>

              <Button type="submit" disabled={busy} className="w-full">
                {busy ? <Spinner aria-hidden /> : null}
                {submitLabel}
              </Button>

              {returnHost ? (
                <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
                  <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
                  <span>
                    Continuing to{" "}
                    <span className="font-mono text-foreground" translate="no">
                      {returnHost}
                    </span>
                  </span>
                </p>
              ) : null}
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
