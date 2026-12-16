"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import {
  KeyRoundIcon,
  SaveIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { CopyButton } from "@/components/kit/copy-button"
import { FormBar } from "@/components/kit/form-bar"
import { FormCard, FormGrid } from "@/components/kit/form-layout"
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard"
import { LinkButton } from "@/components/kit/link-button"
import { MultiSelect, type SelectOption } from "@/components/kit/multi-select"
import { PageHeader } from "@/components/kit/page-header"
import { SelectField } from "@/components/kit/select-field"
import { StatusBadge } from "@/components/kit/status-badge"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import {
  aegisApi,
  type ManagedProject,
  type ProjectInput,
  type TokenRecord,
  type UserRecord,
} from "@/lib/aegis-api"
import { SITE_STATUS } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"

type Draft = {
  name: string
  domain: string
  upstream: string
  enabled: boolean
  auth_mode: "public" | "protected"
  mtls_enabled: boolean
  mtls_groups_text: string
  mtls_match: "any" | "all"
  users_enabled: boolean
  tokens_enabled: boolean
  user_ids: string[]
  token_ids: string[]
  note: string
}

function initialDraft(p?: ManagedProject): Draft {
  if (!p) {
    return {
      name: "",
      domain: "",
      upstream: "127.0.0.1:",
      enabled: true,
      auth_mode: "protected",
      mtls_enabled: true,
      mtls_groups_text: "",
      mtls_match: "any",
      users_enabled: false,
      tokens_enabled: false,
      user_ids: [],
      token_ids: [],
      note: "",
    }
  }
  return {
    name: p.name,
    domain: p.domain,
    upstream: p.upstream,
    enabled: p.enabled,
    auth_mode: p.auth_mode,
    mtls_enabled: p.mtls_enabled,
    mtls_groups_text: p.mtls_groups.join(", "),
    mtls_match: p.mtls_match,
    users_enabled: p.users_enabled,
    tokens_enabled: p.tokens_enabled,
    user_ids: [...p.user_ids],
    token_ids: [...p.token_ids],
    note: p.note,
  }
}

function parseGroups(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function toPayload(draft: Draft): ProjectInput {
  return {
    name: draft.name.trim(),
    domain: draft.domain.trim(),
    upstream: draft.upstream.trim(),
    enabled: draft.enabled,
    auth_mode: draft.auth_mode,
    mtls_enabled: draft.auth_mode === "protected" && draft.mtls_enabled,
    mtls_groups:
      draft.auth_mode === "protected" && draft.mtls_enabled
        ? parseGroups(draft.mtls_groups_text)
        : [],
    mtls_match: draft.mtls_match,
    users_enabled: draft.auth_mode === "protected" && draft.users_enabled,
    tokens_enabled: draft.auth_mode === "protected" && draft.tokens_enabled,
    user_ids:
      draft.auth_mode === "protected" && draft.users_enabled
        ? draft.user_ids
        : [],
    token_ids:
      draft.auth_mode === "protected" && draft.tokens_enabled
        ? draft.token_ids
        : [],
    note: draft.note.trim(),
  }
}

export function ProjectFormScreen({
  baseDomain,
  initial,
  initialPreview = "",
  users,
  tokens,
}: {
  baseDomain: string
  initial?: ManagedProject
  initialPreview?: string
  users: UserRecord[]
  tokens: TokenRecord[]
}) {
  const router = useRouter()
  const isEdit = Boolean(initial)
  const baseline = useMemo(() => initialDraft(initial), [initial])
  const [draft, setDraft] = useState<Draft>(baseline)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [preview, setPreview] = useState(initialPreview)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [savedClean, setSavedClean] = useState(false)

  const dirty = useMemo(
    () => !savedClean && JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline, savedClean]
  )

  const userOptions = useMemo<SelectOption[]>(
    () =>
      users.map((u) => ({
        value: u.id,
        label: u.enabled ? `${u.name} (${u.login})` : `${u.name} (${u.login} - disabled)`,
        text: `${u.name} (${u.login})`,
      })),
    [users]
  )

  const tokenOptions = useMemo<SelectOption[]>(
    () =>
      tokens.map((t) => ({
        value: t.id,
        label: t.enabled ? `${t.name} (${t.prefix}...)` : `${t.name} (revoked)`,
        text: t.name,
      })),
    [tokens]
  )

  // Fetch live Caddyfile preview whenever the draft changes and has required fields.
  useEffect(() => {
    if (!dirty && initialPreview) {
      return
    }
    const payload: ProjectInput = {
      ...toPayload(draft),
      ...(initial?.id ? { id: initial.id } : {}),
    }
    if (!payload.name || !payload.domain || !payload.upstream) {
      return
    }
    const timer = window.setTimeout(() => {
      void aegisApi
        .previewProject(payload)
        .then((res) => setPreview(res.caddyfile))
        .catch(() => {
          // Keep last valid preview while typing incomplete values.
        })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [dirty, draft, initial?.id, initialPreview])

  const submit = useCallback(async () => {
    setErrorMessage(null)
    const payload = toPayload(draft)
    if (!payload.name) {
      setErrorMessage("Project name is required.")
      return
    }
    if (!payload.domain) {
      setErrorMessage("Domain is required.")
      return
    }
    if (!payload.upstream) {
      setErrorMessage("Upstream address is required.")
      return
    }
    if (
      payload.auth_mode === "protected" &&
      !payload.mtls_enabled &&
      !payload.users_enabled &&
      !payload.tokens_enabled
    ) {
      setErrorMessage(
        "Enable at least one authentication method or switch to Public."
      )
      return
    }
    if (payload.users_enabled && payload.user_ids.length === 0) {
      setErrorMessage("Select at least one user for Login & Password auth.")
      return
    }
    if (payload.tokens_enabled && payload.token_ids.length === 0) {
      setErrorMessage("Select at least one token for Token auth.")
      return
    }

    setSaving(true)
    try {
      if (initial) {
        await aegisApi.updateProject(initial.id, payload)
        toast.add({
          title: `Saved ${payload.domain} and reloaded Caddy`,
          type: "success",
        })
      } else {
        await aegisApi.createProject(payload)
        toast.add({
          title: `Created ${payload.domain} and reloaded Caddy`,
          type: "success",
        })
      }
      setSavedClean(true)
      router.push("/projects")
      router.refresh()
    } catch (err) {
      const msg = describeError(err)
      setErrorMessage(msg)
      toast.add({ title: msg, type: "error" })
    } finally {
      setSaving(false)
    }
  }, [draft, initial, router])

  const guard = useLeaveGuard(dirty)

  const handleDelete = useCallback(async () => {
    if (!initial) return
    await aegisApi.deleteProject(initial.id)
    setSavedClean(true)
    toast.add({ title: `Deleted ${initial.domain}`, type: "success" })
    router.push("/projects")
    router.refresh()
  }, [initial, router])

  const appendBaseDomain = () => {
    const trimmed = draft.domain.trim().replace(/\.+$/, "")
    if (!trimmed) {
      setDraft((d) => ({ ...d, domain: `app.${baseDomain}` }))
      return
    }
    if (!trimmed.includes(".")) {
      setDraft((d) => ({ ...d, domain: `${trimmed}.${baseDomain}` }))
    }
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        title={isEdit ? initial!.domain : "New project"}
        mono={isEdit}
        back={{ href: "/projects", label: "Projects" }}
        meta={
          isEdit ? (
            <StatusBadge
              look={initial!.enabled ? SITE_STATUS.active : SITE_STATUS.disabled}
            />
          ) : null
        }
        actions={
          isEdit ? (
            <Button
              variant="destructive"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon data-icon="inline-start" aria-hidden />
              Delete project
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
            <>
              <FormCard title="Site & upstream">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="project-name">Name</FieldLabel>
                    <Input
                      id="project-name"
                      value={draft.name}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, name: e.target.value }))
                      }
                      placeholder="FastAPI Service"
                      required
                    />
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="project-domain">Domain</FieldLabel>
                    <div className="flex items-center gap-2">
                      <Input
                        id="project-domain"
                        className="font-mono"
                        value={draft.domain}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, domain: e.target.value }))
                        }
                        placeholder={`test.${baseDomain}`}
                        required
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="max-sm:h-10 pointer-coarse:h-10"
                        onClick={appendBaseDomain}
                      >
                        .{baseDomain}
                      </Button>
                    </div>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="project-upstream">Upstream</FieldLabel>
                    <Input
                      id="project-upstream"
                      className="font-mono"
                      value={draft.upstream}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, upstream: e.target.value }))
                      }
                      placeholder="127.0.0.1:10110"
                      required
                    />
                    <FieldDescription>
                      Host and port or http(s)://host:port target for reverse_proxy.
                    </FieldDescription>
                  </Field>

                  <Field orientation="horizontal" className="items-start">
                    <Switch
                      id="project-enabled"
                      className="mt-0.5 shrink-0"
                      checked={draft.enabled}
                      onCheckedChange={(checked) =>
                        setDraft((d) => ({ ...d, enabled: checked }))
                      }
                    />
                    <FieldContent>
                      <FieldLabel htmlFor="project-enabled">Enabled</FieldLabel>
                      <FieldDescription>
                        Disabled sites are omitted from Caddy configuration.
                      </FieldDescription>
                    </FieldContent>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="project-note">
                      Note <span className="font-normal text-muted-foreground">optional</span>
                    </FieldLabel>
                    <Textarea
                      id="project-note"
                      rows={2}
                      value={draft.note}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, note: e.target.value }))
                      }
                    />
                  </Field>
                </FieldGroup>
              </FormCard>

              <FormCard title="Caddyfile preview">
                <div className="grid min-w-0 gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      Rendered snippet applied on save
                    </span>
                    {preview ? (
                      <CopyButton value={preview} label="Copy Caddyfile" />
                    ) : null}
                  </div>
                  <pre className="w-full max-w-full overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed text-foreground ring-1 ring-card-edge">
                    {preview || "# Fill in name, domain, and upstream to preview."}
                  </pre>
                </div>
              </FormCard>
            </>
          }
          right={
            <FormCard title="Access policy">
              <FieldGroup>
                <Field>
                  <FieldLabel>Mode</FieldLabel>
                  <RadioGroup
                    value={draft.auth_mode}
                    onValueChange={(value) =>
                      setDraft((d) => ({
                        ...d,
                        auth_mode: value === "public" ? "public" : "protected",
                      }))
                    }
                    className="grid gap-2"
                  >
                    <div className="flex items-start gap-2.5 rounded-lg p-3 ring-1 ring-card-edge">
                      <RadioGroupItem
                        id="auth-protected"
                        value="protected"
                        className="mt-0.5"
                      />
                      <div className="grid gap-0.5">
                        <Label htmlFor="auth-protected">Protected</Label>
                        <span className="text-xs text-muted-foreground">
                          Combine any methods below. Satisfying any enabled method grants access.
                        </span>
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5 rounded-lg p-3 ring-1 ring-card-edge">
                      <RadioGroupItem
                        id="auth-public"
                        value="public"
                        className="mt-0.5"
                      />
                      <div className="grid gap-0.5">
                        <Label htmlFor="auth-public">Public (No auth)</Label>
                        <span className="text-xs text-muted-foreground">
                          Direct reverse proxy with no client certificate or credential check.
                        </span>
                      </div>
                    </div>
                  </RadioGroup>
                </Field>

                {draft.auth_mode === "protected" ? (
                  <div className="grid gap-4">
                    {/* mTLS */}
                    <div className="grid gap-3 rounded-lg p-3.5 ring-1 ring-card-edge">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldCheckIcon
                            className="size-4 text-muted-foreground"
                            aria-hidden
                          />
                          <Label htmlFor="method-mtls">mTLS certificate</Label>
                        </div>
                        <Switch
                          id="method-mtls"
                          checked={draft.mtls_enabled}
                          onCheckedChange={(checked) =>
                            setDraft((d) => ({ ...d, mtls_enabled: checked }))
                          }
                        />
                      </div>
                      {draft.mtls_enabled ? (
                        <div className="grid gap-3">
                          <Field>
                            <FieldLabel htmlFor="mtls-groups">
                              Allowed groups{" "}
                              <span className="font-normal text-muted-foreground">
                                optional
                              </span>
                            </FieldLabel>
                            <Input
                              id="mtls-groups"
                              className="font-mono"
                              value={draft.mtls_groups_text}
                              onChange={(e) =>
                                setDraft((d) => ({
                                  ...d,
                                  mtls_groups_text: e.target.value,
                                }))
                              }
                              placeholder="admin, ops"
                            />
                            <FieldDescription>
                              Comma-separated. Leave empty to allow any valid certificate in this scope.
                            </FieldDescription>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="mtls-match">
                              Group match
                            </FieldLabel>
                            <SelectField
                              id="mtls-match"
                              value={draft.mtls_match}
                              onValueChange={(v) =>
                                setDraft((d) => ({
                                  ...d,
                                  mtls_match: v === "all" ? "all" : "any",
                                }))
                              }
                              options={[
                                { value: "any", label: "Any listed group" },
                                { value: "all", label: "All listed groups" },
                              ]}
                            />
                          </Field>
                        </div>
                      ) : null}
                    </div>

                    {/* Users (HTTP Basic Auth) */}
                    <div className="grid gap-3 rounded-lg p-3.5 ring-1 ring-card-edge">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <UsersIcon
                            className="size-4 text-muted-foreground"
                            aria-hidden
                          />
                          <Label htmlFor="method-users">
                            Login & Password (HTTP Basic Auth)
                          </Label>
                        </div>
                        <Switch
                          id="method-users"
                          checked={draft.users_enabled}
                          onCheckedChange={(checked) =>
                            setDraft((d) => ({ ...d, users_enabled: checked }))
                          }
                        />
                      </div>
                      {draft.users_enabled ? (
                        <Field>
                          <div className="flex items-center justify-between gap-2">
                            <FieldLabel>Allowed users</FieldLabel>
                            <LinkButton
                              href="/users"
                              variant="outline"
                              size="xs"
                            >
                              Manage users
                            </LinkButton>
                          </div>
                          <MultiSelect
                            aria-label="Allowed users"
                            options={userOptions}
                            value={draft.user_ids}
                            onChange={(ids) =>
                              setDraft((d) => ({ ...d, user_ids: ids }))
                            }
                            placeholder="Select users..."
                            noun="users"
                          />
                          {users.length === 0 ? (
                            <FieldDescription>
                              No users created yet. Create one in Users first.
                            </FieldDescription>
                          ) : null}
                        </Field>
                      ) : null}
                    </div>

                    {/* Tokens */}
                    <div className="grid gap-3 rounded-lg p-3.5 ring-1 ring-card-edge">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <KeyRoundIcon
                            className="size-4 text-muted-foreground"
                            aria-hidden
                          />
                          <Label htmlFor="method-tokens">
                            API Tokens (Bearer / Aegis-Token)
                          </Label>
                        </div>
                        <Switch
                          id="method-tokens"
                          checked={draft.tokens_enabled}
                          onCheckedChange={(checked) =>
                            setDraft((d) => ({ ...d, tokens_enabled: checked }))
                          }
                        />
                      </div>
                      {draft.tokens_enabled ? (
                        <Field>
                          <div className="flex items-center justify-between gap-2">
                            <FieldLabel>Allowed tokens</FieldLabel>
                            <LinkButton
                              href="/tokens"
                              variant="outline"
                              size="xs"
                            >
                              Manage tokens
                            </LinkButton>
                          </div>
                          <MultiSelect
                            aria-label="Allowed tokens"
                            options={tokenOptions}
                            value={draft.token_ids}
                            onChange={(ids) =>
                              setDraft((d) => ({ ...d, token_ids: ids }))
                            }
                            placeholder="Select tokens..."
                            noun="tokens"
                          />
                          {tokens.length === 0 ? (
                            <FieldDescription>
                              No tokens created yet. Create one in Tokens first.
                            </FieldDescription>
                          ) : null}
                        </Field>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {errorMessage ? <FieldError>{errorMessage}</FieldError> : null}
              </FieldGroup>
            </FormCard>
          }
        />

        <FormBar
          status={dirty ? "Unsaved changes" : undefined}
          errors={errorMessage ? [errorMessage] : undefined}
        >
          <LinkButton href="/projects" variant="outline">
            Cancel
          </LinkButton>
          <ActionButton
            type="submit"
            busy={saving}
            icon={<SaveIcon aria-hidden />}
          >
            Save & reload Caddy
          </ActionButton>
        </FormBar>
      </form>

      <LeaveGuardDialog guard={guard} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={initial ? `Delete ${initial.domain}?` : "Delete project?"}
        description="This removes the site from Caddy and reloads the proxy immediately."
        action="Delete project"
        onConfirm={handleDelete}
      />
    </div>
  )
}
