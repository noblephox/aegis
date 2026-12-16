"use client"

import { useState } from "react"
import { EyeIcon, EyeOffIcon, RefreshCwIcon, Undo2Icon } from "lucide-react"

import { CopyButton } from "@/components/kit/copy-button"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { TOUCH_FIELD } from "@/lib/touch-field"

/** What a hidden secret shows: one dot per character, at most 24. */
const MASK = "•"
const maskOf = (value: string) =>
  MASK.repeat(Math.min(24, Math.max(8, value.length)))

/**
 * A read-only secret (API token, webhook secret): masked by default, with
 * reveal and copy. Regenerating at once goes through <ConfirmDialog>, next to
 * it; in a form, where it only counts once saved, `onRotate` adds a Rotate
 * button that turns into Undo (`rotated`, `onUndo`), and the field's note says
 * which secret still works.
 *
 * Never a `type="password"` input: password managers offer to save one, and
 * would store the token as a login for this site. It is a text input that
 * shows dots while hidden (the secret is not in the DOM until revealed, so
 * neither a manager nor a selection picks it up; Copy copies the real value),
 * with every manager's opt-out (`autocomplete="off"`, `data-1p-ignore`,
 * `data-lpignore`, `data-bwignore`, `data-form-type="other"`).
 */
export function SecretField({
  id,
  value,
  label,
  rotated = false,
  onRotate,
  onUndo,
}: {
  id: string
  value: string
  /** What the secret is, for the buttons' accessible names. */
  label: string
  /** The value is a new one, not saved yet. */
  rotated?: boolean
  onRotate?: () => void
  onUndo?: () => void
}) {
  const [shown, setShown] = useState(false)
  const secret = (
    <InputGroup className={TOUCH_FIELD}>
      <InputGroupInput
        id={id}
        readOnly
        aria-label={label}
        type="text"
        value={shown ? value : maskOf(value)}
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
        onFocus={(event) => event.currentTarget.select()}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
        >
          {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
        </InputGroupButton>
        <CopyButton value={value} label={label} size="icon-xs" />
      </InputGroupAddon>
    </InputGroup>
  )
  if (!onRotate) return secret
  const Icon = rotated ? Undo2Icon : RefreshCwIcon
  return (
    <div className="flex min-w-0 items-center gap-2">
      {secret}
      {/* One button, one width: pressing it moves neither it nor the focus. */}
      <Button
        type="button"
        variant="outline"
        className="min-w-24 max-sm:h-10 pointer-coarse:h-10"
        onClick={rotated ? onUndo : onRotate}
      >
        <Icon data-icon="inline-start" aria-hidden />
        {rotated ? "Undo" : "Rotate"}
      </Button>
    </div>
  )
}
