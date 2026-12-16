"use client"

import { useCallback, useEffect, useState } from "react"
import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { toast } from "@/components/ui/toast"
import { describeError } from "@/lib/api"
import { TOUCH_FIELD } from "@/lib/touch-field"

const MASK = "••••••••••••"
const AUTO_HIDE_MS = 60_000

/**
 * Compact masked secret cell for table rows. Fetches the plaintext secret
 * on demand via POST only when the operator clicks Reveal or Copy, so
 * plaintext credentials never travel in SSR HTML or list payloads.
 * Revealed values are wiped from React state on Hide, tab hide, or after 60s.
 */
export function InlineSecret({
  hasSecret,
  fallback,
  label,
  onReveal,
}: {
  hasSecret: boolean
  fallback?: string
  label: string
  onReveal: () => Promise<string>
}) {
  const [value, setValue] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const hideAndWipe = useCallback(() => {
    setShown(false)
    setValue(null)
  }, [])

  useEffect(() => {
    if (!shown) return
    const timer = window.setTimeout(hideAndWipe, AUTO_HIDE_MS)
    const onVisibility = () => {
      if (document.hidden) hideAndWipe()
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [shown, hideAndWipe])

  const fetchSecret = useCallback(async () => {
    setBusy(true)
    try {
      return await onReveal()
    } finally {
      setBusy(false)
    }
  }, [onReveal])

  if (!hasSecret) {
    return (
      <span className="truncate font-mono text-xs text-muted-foreground">
        {fallback || "—"}
      </span>
    )
  }

  const toggleReveal = async () => {
    if (shown) {
      hideAndWipe()
      return
    }
    try {
      const secret = await fetchSecret()
      setValue(secret)
      setShown(true)
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }

  const handleCopy = async () => {
    try {
      const secret = shown && value !== null ? value : await fetchSecret()
      await navigator.clipboard.writeText(secret)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }

  return (
    <div className="relative z-10 flex min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
        {shown && value ? value : fallback || MASK}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-label={shown ? `Hide ${label}` : `Reveal ${label}`}
        aria-pressed={shown}
        onClick={() => void toggleReveal()}
      >
        {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-label={`Copy ${label}`}
        onClick={() => void handleCopy()}
      >
        {copied ? (
          <CheckIcon className="text-ok" aria-hidden />
        ) : (
          <CopyIcon aria-hidden />
        )}
      </Button>
    </div>
  )
}

/**
 * Form-card masked secret field that fetches the stored credential on demand
 * via POST only when the operator clicks Reveal or Copy, and wipes it from
 * state on Hide, tab hide, or after 60 seconds.
 */
export function StoredSecretField({
  id,
  label,
  onReveal,
  onRevealedValue,
}: {
  id: string
  label: string
  onReveal: () => Promise<string>
  onRevealedValue?: (secret: string | null) => void
}) {
  const [value, setValue] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const hideAndWipe = useCallback(() => {
    setShown(false)
    setValue(null)
    onRevealedValue?.(null)
  }, [onRevealedValue])

  useEffect(() => {
    if (!shown) return
    const timer = window.setTimeout(hideAndWipe, AUTO_HIDE_MS)
    const onVisibility = () => {
      if (document.hidden) hideAndWipe()
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [shown, hideAndWipe])

  const fetchSecret = useCallback(async () => {
    setBusy(true)
    try {
      return await onReveal()
    } finally {
      setBusy(false)
    }
  }, [onReveal])

  const toggleReveal = async () => {
    if (shown) {
      hideAndWipe()
      return
    }
    try {
      const secret = await fetchSecret()
      setValue(secret)
      setShown(true)
      onRevealedValue?.(secret)
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }

  const handleCopy = async () => {
    try {
      const secret = shown && value !== null ? value : await fetchSecret()
      await navigator.clipboard.writeText(secret)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }

  return (
    <InputGroup className={TOUCH_FIELD}>
      <InputGroupInput
        id={id}
        readOnly
        aria-label={label}
        type="text"
        value={shown && value ? value : "••••••••••••••••"}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        data-form-type="other"
        data-masked={shown ? undefined : ""}
        className="font-mono"
        onFocus={(event) => {
          if (shown) event.currentTarget.select()
        }}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          disabled={busy}
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={shown}
          onClick={() => void toggleReveal()}
        >
          {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
        </InputGroupButton>
        <InputGroupButton
          size="icon-xs"
          disabled={busy}
          aria-label={`Copy ${label}`}
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <CheckIcon className="text-ok" aria-hidden />
          ) : (
            <CopyIcon aria-hidden />
          )}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}
