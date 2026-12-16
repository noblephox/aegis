"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import {
  DicesIcon,
  EyeIcon,
  EyeOffIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react"

import { StoredSecretField } from "@/app/(panel)/_components/inline-secret"
import { ActionButton } from "@/components/kit/action-button"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { CopyButton } from "@/components/kit/copy-button"
import { FormBar } from "@/components/kit/form-bar"
import { FormCard, FormGrid } from "@/components/kit/form-layout"
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard"
import { LinkButton } from "@/components/kit/link-button"
import { PageHeader } from "@/components/kit/page-header"
import { StatusBadge } from "@/components/kit/status-badge"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { aegisApi, type UserRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"

function generatePassword(): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_"
  const limit = Math.floor(256 / alphabet.length) * alphabet.length
  let out = ""
  const buf = new Uint8Array(32)
  while (out.length < 22) {
    crypto.getRandomValues(buf)
    for (const b of buf) {
      if (b < limit) {
        out += alphabet[b % alphabet.length]
        if (out.length === 22) break
      }
    }
  }
  return out
}

type Draft = {
  name: string
  login: string
  password: string
  enabled: boolean
  note: string
}

export function UserFormScreen({ initial }: { initial?: UserRecord }) {
  const router = useRouter()
  const isEdit = Boolean(initial)
  const baseline = useMemo<Draft>(
    () => ({
      name: initial?.name ?? "",
      login: initial?.login ?? "",
      password: "",
      enabled: initial?.enabled ?? true,
      note: initial?.note ?? "",
    }),
    [initial]
  )
  const [draft, setDraft] = useState<Draft>(baseline)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [savedClean, setSavedClean] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const dirty = useMemo(
    () => !savedClean && JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline, savedClean]
  )

  const guard = useLeaveGuard(dirty)

  const submit = useCallback(async () => {
    setErrorMessage(null)
    if (!draft.name.trim() || !draft.login.trim()) {
      setErrorMessage("Name and login are required.")
      return
    }
    if (!isEdit && draft.password.length < 8) {
      setErrorMessage("Password must be at least 8 characters.")
      return
    }
    if (isEdit && draft.password.length > 0 && draft.password.length < 8) {
      setErrorMessage("New password must be at least 8 characters.")
      return
    }
    setSaving(true)
    try {
      if (initial) {
        await aegisApi.updateUser(initial.id, {
          name: draft.name.trim(),
          login: draft.login.trim(),
          password: draft.password || undefined,
          enabled: draft.enabled,
          note: draft.note.trim(),
        })
        toast.add({
          title: `Saved user ${draft.login.trim()}`,
          type: "success",
        })
      } else {
        await aegisApi.createUser({
          name: draft.name.trim(),
          login: draft.login.trim(),
          password: draft.password,
          enabled: draft.enabled,
          note: draft.note.trim(),
        })
        toast.add({
          title: `Created user ${draft.login.trim()}`,
          type: "success",
        })
      }
      setSavedClean(true)
      router.push("/users")
      router.refresh()
    } catch (err) {
      const msg = describeError(err)
      setErrorMessage(msg)
      toast.add({ title: msg, type: "error" })
    } finally {
      setSaving(false)
    }
  }, [draft, initial, isEdit, router])

  const handleDelete = useCallback(async () => {
    if (!initial) return
    await aegisApi.deleteUser(initial.id)
    setSavedClean(true)
    toast.add({ title: `Deleted user ${initial.login}`, type: "success" })
    router.push("/users")
    router.refresh()
  }, [initial, router])

  return (
    <div className="grid gap-6">
      <PageHeader
        title={isEdit ? initial!.login : "New user"}
        mono={isEdit}
        back={{ href: "/users", label: "Users" }}
        meta={
          isEdit ? (
            <StatusBadge
              look={
                initial!.enabled
                  ? ACCOUNT_STATUS.active
                  : ACCOUNT_STATUS.disabled
              }
            />
          ) : null
        }
        actions={
          isEdit ? (
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
              <Trash2Icon data-icon="inline-start" aria-hidden />
              Delete user
            </Button>
          ) : null
        }
      />

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="grid gap-6"
      >
        <FormGrid
          left={
            <FormCard title="Account">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="user-name">Name</FieldLabel>
                  <Input
                    id="user-name"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, name: e.target.value }))
                    }
                    required
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="user-login">Login</FieldLabel>
                  <Input
                    id="user-login"
                    className="font-mono"
                    value={draft.login}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, login: e.target.value }))
                    }
                    required
                  />
                </Field>

                <Field orientation="horizontal" className="items-start">
                  <Switch
                    id="user-enabled"
                    className="mt-0.5 shrink-0"
                    checked={draft.enabled}
                    onCheckedChange={(checked) =>
                      setDraft((d) => ({ ...d, enabled: checked }))
                    }
                  />
                  <div className="grid gap-1">
                    <FieldLabel htmlFor="user-enabled">Enabled</FieldLabel>
                    <FieldDescription>
                      Disabled users are rejected immediately across all projects.
                    </FieldDescription>
                  </div>
                </Field>

                <Field>
                  <FieldLabel htmlFor="user-note">
                    Note{" "}
                    <span className="font-normal text-muted-foreground">
                      optional
                    </span>
                  </FieldLabel>
                  <Textarea
                    id="user-note"
                    rows={3}
                    value={draft.note}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, note: e.target.value }))
                    }
                  />
                </Field>
              </FieldGroup>
            </FormCard>
          }
          right={
            <FormCard title="Credentials">
              <FieldGroup>
                {isEdit && initial?.has_secret ? (
                  <Field>
                    <FieldLabel htmlFor="stored-password">
                      Stored password
                    </FieldLabel>
                    <StoredSecretField
                      id="stored-password"
                      label="stored password"
                      onReveal={async () =>
                        (await aegisApi.revealUserSecret(initial.id)).secret
                      }
                    />
                    <FieldDescription>
                      Encrypted at rest with AES-256-GCM; verified against Argon2id on login.
                    </FieldDescription>
                  </Field>
                ) : null}

                <Field>
                  <FieldLabel htmlFor="user-password">
                    {isEdit ? "Replace password" : "Password"}{" "}
                    {isEdit ? (
                      <span className="font-normal text-muted-foreground">
                        optional
                      </span>
                    ) : null}
                  </FieldLabel>
                  <div className="flex items-center gap-2">
                    <InputGroup className="flex-1">
                      <InputGroupInput
                        id="user-password"
                        type={showPassword ? "text" : "password"}
                        className="font-mono"
                        value={draft.password}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, password: e.target.value }))
                        }
                        autoComplete="new-password"
                        spellCheck={false}
                        autoCorrect="off"
                        autoCapitalize="off"
                        data-1p-ignore=""
                        data-lpignore="true"
                        data-bwignore=""
                        data-form-type="other"
                        required={!isEdit}
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label={
                            showPassword ? "Hide password" : "Show password"
                          }
                          aria-pressed={showPassword}
                          onClick={() => setShowPassword((v) => !v)}
                        >
                          {showPassword ? (
                            <EyeOffIcon aria-hidden />
                          ) : (
                            <EyeIcon aria-hidden />
                          )}
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setDraft((d) => ({ ...d, password: generatePassword() }))
                      }
                    >
                      <DicesIcon data-icon="inline-start" aria-hidden />
                      Generate
                    </Button>
                    {draft.password ? (
                      <CopyButton
                        value={draft.password}
                        label="Copy password"
                      />
                    ) : null}
                  </div>
                  <FieldDescription>
                    {isEdit
                      ? "Leave empty to keep the current password."
                      : "Minimum 8 characters. Authenticates via HTTP Basic Auth."}
                  </FieldDescription>
                </Field>

                {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
              </FieldGroup>
            </FormCard>
          }
        />

        <FormBar
          status={dirty ? "Unsaved changes" : undefined}
          errors={errorMessage ? [errorMessage] : undefined}
        >
          <LinkButton href="/users" variant="outline">
            Cancel
          </LinkButton>
          <ActionButton
            type="submit"
            busy={saving}
            icon={<SaveIcon aria-hidden />}
          >
            {isEdit ? "Save changes" : "Create user"}
          </ActionButton>
        </FormBar>
      </form>

      <LeaveGuardDialog guard={guard} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={initial ? `Delete user ${initial.login}?` : "Delete user?"}
        description="This immediately revokes Basic Auth access for this user across all projects."
        action="Delete user"
        onConfirm={handleDelete}
      />
    </div>
  )
}
