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
import { cn } from "@/lib/utils"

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
  className,
}: {
  id: string
  value: string
  /** What the secret is, for the buttons' accessible names. */
  label: string
  /** The value is a new one, not saved yet. */
  rotated?: boolean
  onRotate?: () => void
  onUndo?: () => void
  className?: string
}) {
  const [shown, setShown] = useState(false)
  const secret = (
    <InputGroup
      className={cn(
        TOUCH_FIELD,
        "max-sm:h-10 pointer-coarse:h-10",
        onRotate ? "sm:flex-1" : className
      )}
    >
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
        translate="no"
        className="font-mono text-xs leading-5 max-sm:text-base pointer-coarse:text-base"
        onFocus={(event) => event.currentTarget.select()}
      />
      <InputGroupAddon
        align="inline-end"
        className="py-0 pr-1 has-[>button]:mr-0 has-[>button]:pr-1 max-sm:gap-1 max-sm:pr-0.5 max-sm:has-[>button]:pr-0.5 pointer-coarse:pr-0.5 pointer-coarse:has-[>button]:pr-0.5 pointer-coarse:has-[>button~button]:gap-1"
      >
        <InputGroupButton
          size="icon-xs"
          className="max-sm:size-9 pointer-coarse:size-9"
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
        >
          {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
        </InputGroupButton>
        <CopyButton
          value={value}
          label={label}
          size="icon-xs"
          className="max-sm:size-9 pointer-coarse:size-9"
        />
      </InputGroupAddon>
    </InputGroup>
  )
  if (!onRotate) return secret
  const Icon = rotated ? Undo2Icon : RefreshCwIcon
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center",
        className
      )}
    >
      {secret}
      {/* One button, one width: pressing it moves neither it nor the focus. */}
      <Button
        type="button"
        variant="outline"
        className="min-w-24 self-start max-sm:h-10 sm:self-auto pointer-coarse:h-10"
        onClick={rotated ? onUndo : onRotate}
      >
        <Icon data-icon="inline-start" aria-hidden />
        {rotated ? "Undo" : "Rotate"}
      </Button>
    </div>
  )
}
