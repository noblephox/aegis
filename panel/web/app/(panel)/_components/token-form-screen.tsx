"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react"

import { StoredSecretField } from "@/app/(panel)/_components/inline-secret"
import { ActionButton } from "@/components/kit/action-button"
import { useNow } from "@/components/kit/ashy-context"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { FormBar } from "@/components/kit/form-bar"
import { FormCard, FormGrid } from "@/components/kit/form-layout"
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard"
import { LinkButton } from "@/components/kit/link-button"
import { PageHeader } from "@/components/kit/page-header"
import { SelectField } from "@/components/kit/select-field"
import { StatusBadge } from "@/components/kit/status-badge"
import { Time } from "@/components/kit/time"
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
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { aegisApi, type TokenRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS, tokenState } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"

type ExpiryPreset = "keep" | "never" | "30d" | "90d" | "365d"

function expiryFromPreset(
  preset: ExpiryPreset,
  current: string | null
): string | null {
  if (preset === "keep") return current
  if (preset === "never") return null
  const days = preset === "30d" ? 30 : preset === "90d" ? 90 : 365
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

type Draft = {
  name: string
  mode: "auto" | "custom"
  customToken: string
  expiry: ExpiryPreset
  enabled: boolean
  note: string
}

export function TokenFormScreen({ initial }: { initial?: TokenRecord }) {
  const router = useRouter()
  const nowIso = useNow()
  const nowMs = nowIso ? Date.parse(nowIso) : 0
  const isEdit = Boolean(initial)

  const baseline = useMemo<Draft>(
    () => ({
      name: initial?.name ?? "",
      mode: "auto",
      customToken: "",
      expiry: initial ? (initial.expires_at ? "keep" : "never") : "never",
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
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null)
  const [copiedBearer, setCopiedBearer] = useState(false)
  const [showCustomToken, setShowCustomToken] = useState(false)

  const fetchTokenSecret = useCallback(async () => {
    if (!initial) return ""
    const res = await aegisApi.revealTokenSecret(initial.id)
    return res.secret
  }, [initial])

  const copyBearerHeader = useCallback(async () => {
    try {
      const secret = revealedSecret ?? (await fetchTokenSecret())
      if (!secret) return
      await navigator.clipboard.writeText(`Authorization: Bearer ${secret}`)
      setCopiedBearer(true)
      window.setTimeout(() => setCopiedBearer(false), 1500)
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    }
  }, [fetchTokenSecret, revealedSecret])

  const dirty = useMemo(
    () => !savedClean && JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline, savedClean]
  )
  const guard = useLeaveGuard(dirty)

  const submit = useCallback(async () => {
    setErrorMessage(null)
    if (!draft.name.trim()) {
      setErrorMessage("Token name is required.")
      return
    }
    if (
      !isEdit &&
      draft.mode === "custom" &&
      draft.customToken.trim().length < 24
    ) {
      setErrorMessage("Custom token must be at least 24 characters.")
      return
    }
    setSaving(true)
    try {
      if (initial) {
        await aegisApi.updateToken(initial.id, {
          name: draft.name.trim(),
          enabled: draft.enabled,
          expires_at: expiryFromPreset(draft.expiry, initial.expires_at),
          note: draft.note.trim(),
        })
        toast.add({
          title: `Saved token ${draft.name.trim()}`,
          type: "success",
        })
        setSavedClean(true)
        router.push("/tokens")
        router.refresh()
      } else {
        const res = await aegisApi.createToken({
          name: draft.name.trim(),
          custom_token:
            draft.mode === "custom" ? draft.customToken.trim() : undefined,
          expires_at: expiryFromPreset(draft.expiry, null),
          note: draft.note.trim(),
        })
        toast.add({
          title: `Created token ${res.token.name}`,
          type: "success",
        })
        setSavedClean(true)
        router.push(`/tokens/${res.token.id}`)
        router.refresh()
      }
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
    await aegisApi.deleteToken(initial.id)
    setSavedClean(true)
    toast.add({ title: `Deleted token ${initial.name}`, type: "success" })
    router.push("/tokens")
    router.refresh()
  }, [initial, router])

  const currentStatus = initial
    ? ACCOUNT_STATUS[tokenState(initial.enabled, initial.expires_at, nowMs)]
    : null

  return (
    <div className="grid gap-6">
      <PageHeader
        title={isEdit ? initial!.name : "New token"}
        back={{ href: "/tokens", label: "Tokens" }}
        meta={currentStatus ? <StatusBadge look={currentStatus} /> : null}
        actions={
          isEdit ? (
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
              <Trash2Icon data-icon="inline-start" aria-hidden />
              Delete token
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
            <FormCard title="Token details">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="token-name">Name</FieldLabel>
                  <Input
                    id="token-name"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, name: e.target.value }))
                    }
                    required
                  />
                </Field>

                {isEdit ? (
                  <Field orientation="horizontal" className="items-start">
                    <Switch
                      id="token-enabled"
                      className="mt-0.5 shrink-0"
                      checked={draft.enabled}
                      onCheckedChange={(checked) =>
                        setDraft((d) => ({ ...d, enabled: checked }))
                      }
                    />
                    <div className="grid gap-1">
                      <FieldLabel htmlFor="token-enabled">Active</FieldLabel>
                      <FieldDescription>
                        Revoked tokens are denied immediately across all assigned projects.
                      </FieldDescription>
                    </div>
                  </Field>
                ) : null}

                <Field>
                  <FieldLabel htmlFor="token-expiry">Expiration</FieldLabel>
                  <SelectField
                    id="token-expiry"
                    value={draft.expiry}
                    onValueChange={(v) =>
                      setDraft((d) => ({
                        ...d,
                        expiry: (v as ExpiryPreset) || "never",
                      }))
                    }
                    options={[
                      ...(initial?.expires_at
                        ? [
                            {
                              value: "keep",
                              label: "Keep current expiration",
                            },
                          ]
                        : []),
                      { value: "never", label: "Never expires" },
                      { value: "30d", label: "30 days from now" },
                      { value: "90d", label: "90 days from now" },
                      { value: "365d", label: "1 year from now" },
                    ]}
                  />
                  {initial?.expires_at ? (
                    <FieldDescription>
                      Currently expires{" "}
                      <Time iso={initial.expires_at} mode="slot" />.
                    </FieldDescription>
                  ) : null}
                </Field>

                <Field>
                  <FieldLabel htmlFor="token-note">
                    Note{" "}
                    <span className="font-normal text-muted-foreground">
                      optional
                    </span>
                  </FieldLabel>
                  <Textarea
                    id="token-note"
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
            <FormCard title="Secret & usage">
              <FieldGroup>
                {isEdit ? (
                  <>
                    <Field>
                      <FieldLabel htmlFor="stored-token">
                        Stored token
                      </FieldLabel>
                      {initial?.has_secret ? (
                        <StoredSecretField
                          id="stored-token"
                          label="stored token"
                          onReveal={fetchTokenSecret}
                          onRevealedValue={setRevealedSecret}
                        />
                      ) : (
                        <Input
                          id="stored-token"
                          readOnly
                          className="font-mono"
                          value={`${initial?.prefix ?? ""}...`}
                        />
                      )}
                      <FieldDescription>
                        Encrypted at rest with AES-256-GCM; verified via SHA-256 hash on each request.
                      </FieldDescription>
                    </Field>

                    {initial?.has_secret ? (
                      <div className="grid min-w-0 gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">
                            Accepted HTTP headers
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => void copyBearerHeader()}
                          >
                            {copiedBearer ? (
                              <CheckIcon
                                data-icon="inline-start"
                                className="text-ok"
                                aria-hidden
                              />
                            ) : (
                              <CopyIcon
                                data-icon="inline-start"
                                aria-hidden
                              />
                            )}
                            Copy Bearer header
                          </Button>
                        </div>
                        <pre className="w-full max-w-full overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground ring-1 ring-card-edge">
                          {`Authorization: Bearer ${revealedSecret ?? "••••••••••••••••"}\nAegis-Token: ${revealedSecret ?? "••••••••••••••••"}`}
                        </pre>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Field>
                      <FieldLabel>Token value</FieldLabel>
                      <RadioGroup
                        value={draft.mode}
                        onValueChange={(v) =>
                          setDraft((d) => ({
                            ...d,
                            mode: v === "custom" ? "custom" : "auto",
                          }))
                        }
                        className="grid gap-2"
                      >
                        <div className="flex items-start gap-2.5 rounded-lg p-3 ring-1 ring-card-edge">
                          <RadioGroupItem
                            id="tok-auto"
                            value="auto"
                            className="mt-0.5"
                          />
                          <div className="grid gap-0.5">
                            <Label htmlFor="tok-auto">
                              Auto-generate high-entropy token
                            </Label>
                            <span className="text-xs text-muted-foreground">
                              Generates a 192-bit aeg_... token automatically.
                            </span>
                          </div>
                        </div>
                        <div className="flex items-start gap-2.5 rounded-lg p-3 ring-1 ring-card-edge">
                          <RadioGroupItem
                            id="tok-custom"
                            value="custom"
                            className="mt-0.5"
                          />
                          <div className="grid gap-0.5">
                            <Label htmlFor="tok-custom">
                              Paste custom token
                            </Label>
                            <span className="text-xs text-muted-foreground">
                              Bring your own token value (minimum 24 characters).
                            </span>
                          </div>
                        </div>
                      </RadioGroup>
                    </Field>

                    {draft.mode === "custom" ? (
                      <Field>
                        <FieldLabel htmlFor="token-custom">
                          Custom token
                        </FieldLabel>
                        <InputGroup>
                          <InputGroupInput
                            id="token-custom"
                            type={showCustomToken ? "text" : "password"}
                            className="font-mono"
                            value={draft.customToken}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                customToken: e.target.value,
                              }))
                            }
                            autoComplete="off"
                            spellCheck={false}
                            autoCorrect="off"
                            autoCapitalize="off"
                            data-1p-ignore=""
                            data-lpignore="true"
                            data-bwignore=""
                            data-form-type="other"
                            required
                          />
                          <InputGroupAddon align="inline-end">
                            <InputGroupButton
                              size="icon-xs"
                              aria-label={
                                showCustomToken
                                  ? "Hide custom token"
                                  : "Show custom token"
                              }
                              aria-pressed={showCustomToken}
                              onClick={() => setShowCustomToken((v) => !v)}
                            >
                              {showCustomToken ? (
                                <EyeOffIcon aria-hidden />
                              ) : (
                                <EyeIcon aria-hidden />
                              )}
                            </InputGroupButton>
                          </InputGroupAddon>
                        </InputGroup>
                        <FieldDescription>
                          Minimum 24 printable ASCII characters without spaces.
                        </FieldDescription>
                      </Field>
                    ) : null}
                  </>
                )}

                {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
              </FieldGroup>
            </FormCard>
          }
        />

        <FormBar
          status={dirty ? "Unsaved changes" : undefined}
          errors={errorMessage ? [errorMessage] : undefined}
        >
          <LinkButton href="/tokens" variant="outline">
            Cancel
          </LinkButton>
          <ActionButton
            type="submit"
            busy={saving}
            icon={<SaveIcon aria-hidden />}
          >
            {isEdit ? "Save changes" : "Create token"}
          </ActionButton>
        </FormBar>
      </form>

      <LeaveGuardDialog guard={guard} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={initial ? `Delete token ${initial.name}?` : "Delete token?"}
        description="This immediately revokes token authentication across all assigned projects."
        action="Delete token"
        onConfirm={handleDelete}
      />
    </div>
  )
}
