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
import { GateShell } from "@/components/kit/gate-shell"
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

const FIELDS = ["username", "password"] as const

type Refusal = {
  title: string
  description?: string
  variant: "destructive" | "warn"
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
  onSubmit?: (
    credentials: LoginCredentials,
    target: string
  ) => Promise<void> | void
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
  const [error, setError] = React.useState<(Refusal & { key: number }) | null>(
    null
  )
  // A new key each time: the same refusal twice is announced twice.
  const refuse = (refusal: Refusal) =>
    setError((last) => ({ ...refusal, key: (last?.key ?? 0) + 1 }))
  const [wrong, setWrong] = React.useState<readonly (keyof LoginCredentials)[]>(
    []
  )

  // Sending disables the fields, which drops the focus: give it back once the
  // refusal is shown and they are enabled again.
  const returnFocus = React.useRef<HTMLElement | null>(null)
  React.useEffect(() => {
    if (error) returnFocus.current?.focus()
  }, [error])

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
    const form = event.currentTarget
    const data = new FormData(form)
    const credentials = {
      username: String(data.get("username") ?? "").trim(),
      password: String(data.get("password") ?? ""),
    }
    // Safari does not focus a clicked button, so fall back to the submitter.
    returnFocus.current = form.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : (event.nativeEvent as SubmitEvent).submitter
    const field = (name: string) =>
      form.querySelector<HTMLElement>(`[name=${name}]`)
    const empty = FIELDS.filter((name) => !credentials[name])
    if (!onSubmit && empty.length) {
      returnFocus.current = field(empty[0])
      setWrong(empty)
      refuse({
        title: "Enter your credentials",
        description: "Both username and password are required.",
        variant: "destructive",
      })
      return
    }
    // The last refusal stays until the answer is in, so the form does not jump.
    setWrong([])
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
          refuse({
            title: "Too many attempts",
            description: caught.message,
            variant: "warn",
          })
        } else {
          if (caught.status === 401) {
            returnFocus.current = field("password")
            setWrong(FIELDS)
          }
          refuse({
            title:
              // The service's own words say it already.
              caught.status === 401 && !caught.message
                ? "Invalid credentials"
                : "Could not sign in",
            description: caught.message,
            variant: "destructive",
          })
        }
      } else {
        refuse({
          title: "Could not sign in",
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
    <GateShell product={product} logo={logo} icon={Icon}>
      <Card>
        <CardContent>
          {/* "dialog" sends nothing: before hydration, Enter would put the password in the URL. */}
          <form
            method="dialog"
            onSubmit={handleSubmit}
            onChange={() => setWrong([])}
            className="grid gap-4"
          >
            {error ? (
              <Alert key={error.key} variant={error.variant}>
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
                aria-invalid={wrong.includes("username") || undefined}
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
                  aria-invalid={wrong.includes("password") || undefined}
                  autoComplete="current-password"
                  placeholder={passwordPlaceholder}
                />
                <InputGroupAddon
                  align="inline-end"
                  className="max-sm:has-[>button]:pr-[7px] pointer-coarse:has-[>button]:pr-[7px]"
                >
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

            <Button
              type="submit"
              disabled={busy}
              className="w-full max-sm:h-10"
            >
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
    </GateShell>
  )
}
