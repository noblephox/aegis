"use client"

import { useCallback, useMemo, useState } from "react"
import {
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  Trash2Icon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { useNow } from "@/components/kit/ashy-context"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { CopyButton } from "@/components/kit/copy-button"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { FilterBar } from "@/components/kit/filter-bar"
import { Freshness } from "@/components/kit/freshness"
import { PageFrame } from "@/components/kit/page-frame"
import { PageHeader } from "@/components/kit/page-header"
import { RowMenu, type RowMenuItem } from "@/components/kit/row-menu"
import { SearchInput } from "@/components/kit/search-input"
import { SecretField } from "@/components/kit/secret-field"
import { SelectField } from "@/components/kit/select-field"
import { EmptyState } from "@/components/kit/states"
import { StatusBadge } from "@/components/kit/status-badge"
import { Time } from "@/components/kit/time"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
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
import { aegisApi, type TokenRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS, tokenState } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"

type ExpiryPreset = "never" | "30d" | "90d" | "365d"

function expiryFromPreset(preset: ExpiryPreset): string | null {
  if (preset === "never") return null
  const days = preset === "30d" ? 30 : preset === "90d" ? 90 : 365
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

export function TokensScreen({
  initial,
  initialAt,
}: {
  initial: TokenRecord[]
  initialAt: number
}) {
  const nowIso = useNow()
  const nowMs = nowIso ? Date.parse(nowIso) : 0
  const [tokens, setTokens] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)
  const [search, setSearch] = useState("")

  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<TokenRecord | null>(null)
  const [name, setName] = useState("")
  const [mode, setMode] = useState<"auto" | "custom">("auto")
  const [customToken, setCustomToken] = useState("")
  const [expiry, setExpiry] = useState<ExpiryPreset>("never")
  const [enabled, setEnabled] = useState(true)
  const [note, setNote] = useState("")
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [revealed, setRevealed] = useState<{
    name: string
    secret: string
  } | null>(null)
  const [deleting, setDeleting] = useState<TokenRecord | null>(null)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.tokens()
      setTokens(next.tokens)
      setUpdatedAt(Date.now())
    } catch (err) {
      toast.add({ title: describeError(err), type: "error" })
    } finally {
      setRefreshing(false)
    }
  }, [])

  const openCreate = () => {
    setEditing(null)
    setName("")
    setMode("auto")
    setCustomToken("")
    setExpiry("never")
    setEnabled(true)
    setNote("")
    setFormError(null)
    setCreateOpen(true)
  }

  const openEdit = useCallback((t: TokenRecord) => {
    setEditing(t)
    setName(t.name)
    setEnabled(t.enabled)
    setNote(t.note)
    setFormError(null)
    setCreateOpen(true)
  }, [])

  const saveToken = async () => {
    setFormError(null)
    if (!name.trim()) {
      setFormError("Token name is required.")
      return
    }
    if (!editing && mode === "custom" && customToken.trim().length < 24) {
      setFormError("Custom token must be at least 24 characters.")
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await aegisApi.updateToken(editing.id, {
          name: name.trim(),
          enabled,
          expires_at: editing.expires_at,
          note: note.trim(),
        })
        toast.add({ title: `Updated token ${name.trim()}`, type: "success" })
        setCreateOpen(false)
      } else {
        const res = await aegisApi.createToken({
          name: name.trim(),
          custom_token: mode === "custom" ? customToken.trim() : undefined,
          expires_at: expiryFromPreset(expiry),
          note: note.trim(),
        })
        setCreateOpen(false)
        setRevealed({ name: res.token.name, secret: res.secret })
        toast.add({ title: `Created token ${res.token.name}`, type: "success" })
      }
      await refresh()
    } catch (err) {
      setFormError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const toggleEnabled = useCallback(
    async (t: TokenRecord) => {
      try {
        await aegisApi.updateToken(t.id, {
          name: t.name,
          enabled: !t.enabled,
          expires_at: t.expires_at,
          note: t.note,
        })
        toast.add({
          title: t.enabled ? `Revoked ${t.name}` : `Re-enabled ${t.name}`,
          type: "success",
        })
        await refresh()
      } catch (err) {
        toast.add({ title: describeError(err), type: "error" })
      }
    },
    [refresh]
  )

  const confirmDelete = useCallback(async () => {
    if (!deleting) return
    await aegisApi.deleteToken(deleting.id)
    toast.add({ title: `Deleted token ${deleting.name}`, type: "success" })
    setDeleting(null)
    await refresh()
  }, [deleting, refresh])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return tokens
    return tokens.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.prefix.toLowerCase().includes(q) ||
        t.note.toLowerCase().includes(q)
    )
  }, [tokens, search])

  const columns = useMemo<Columns<TokenRecord>>(
    () => [
      {
        accessorKey: "name",
        header: "Token",
        meta: { grow: 1.4, minWidth: 200 },
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="truncate font-medium">{row.original.name}</div>
            {row.original.note ? (
              <div className="truncate text-xs text-muted-foreground">
                {row.original.note}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        accessorKey: "prefix",
        header: "Prefix",
        meta: { width: "w-40" },
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.prefix}...
          </span>
        ),
      },
      {
        id: "status",
        header: "Status",
        meta: { width: "w-28" },
        cell: ({ row }) => {
          const state = tokenState(
            row.original.enabled,
            row.original.expires_at,
            nowMs
          )
          return <StatusBadge look={ACCOUNT_STATUS[state]} />
        },
      },
      {
        accessorKey: "project_count",
        header: "Projects",
        meta: { width: "w-24", align: "end" },
        cell: ({ row }) => num(row.original.project_count),
      },
      {
        accessorKey: "expires_at",
        header: "Expires",
        meta: { width: "w-36" },
        cell: ({ row }) => (
          <Time iso={row.original.expires_at} mode="day" empty="Never" />
        ),
      },
      {
        accessorKey: "last_used_at",
        header: "Last used",
        meta: { width: "w-36" },
        cell: ({ row }) => <Time iso={row.original.last_used_at} />,
      },
      {
        id: "actions",
        header: "",
        meta: { width: "w-14", align: "end" },
        enableSorting: false,
        cell: ({ row }) => {
          const t = row.original
          const items: RowMenuItem[] = [
            {
              label: "Edit token",
              icon: PencilIcon,
              onSelect: () => openEdit(t),
            },
            {
              label: t.enabled ? "Revoke token" : "Re-enable token",
              icon: PowerIcon,
              onSelect: () => toggleEnabled(t),
            },
            {
              label: "Delete token",
              icon: Trash2Icon,
              destructive: "dialog",
              onSelect: () => setDeleting(t),
            },
          ]
          return <RowMenu label={`Actions for ${t.name}`} items={items} />
        },
      },
    ],
    [nowMs, openEdit, toggleEnabled]
  )

  return (
    <PageFrame>
      <PageHeader
        title="Tokens"
        freshness={
          <Freshness
            updatedAt={updatedAt}
            loading={refreshing}
            onRefresh={refresh}
          />
        }
        actions={
          <Button onClick={openCreate}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            New token
          </Button>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(t) => t.id}
        loading={refreshing}
        filters={
          <FilterBar
            active={search.trim() ? 1 : 0}
            onClear={() => setSearch("")}
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter tokens by name or prefix..."
                aria-label="Filter tokens"
              />
            }
          />
        }
        empty={
          <EmptyState
            icon={KeyRoundIcon}
            title="No tokens yet"
            description="Create a Bearer / Aegis-Token credential to authenticate scripts, CI jobs, or services."
            action={
              <Button onClick={openCreate}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                New token
              </Button>
            }
          />
        }
      />

      {/* Create / Edit Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void saveToken()
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>
                {editing ? `Edit ${editing.name}` : "New token"}
              </DialogTitle>
              <DialogDescription>
                {editing
                  ? "Update token metadata or toggle access."
                  : "Tokens are stored as SHA-256 hashes; the full value is displayed only once."}
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="token-name">Name</FieldLabel>
                <Input
                  id="token-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </Field>

              {!editing ? (
                <>
                  <Field>
                    <FieldLabel>Token value</FieldLabel>
                    <RadioGroup
                      value={mode}
                      onValueChange={(v) =>
                        setMode(v === "custom" ? "custom" : "auto")
                      }
                      className="grid gap-2"
                    >
                      <div className="flex items-center gap-2">
                        <RadioGroupItem id="tok-auto" value="auto" />
                        <Label htmlFor="tok-auto">
                          Auto-generate high-entropy token
                        </Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <RadioGroupItem id="tok-custom" value="custom" />
                        <Label htmlFor="tok-custom">Paste custom token</Label>
                      </div>
                    </RadioGroup>
                  </Field>

                  {mode === "custom" ? (
                    <Field>
                      <FieldLabel htmlFor="token-custom">
                        Custom token
                      </FieldLabel>
                      <Input
                        id="token-custom"
                        className="font-mono"
                        value={customToken}
                        onChange={(e) => setCustomToken(e.target.value)}
                        autoComplete="off"
                        required
                      />
                      <FieldDescription>
                        Minimum 24 printable ASCII characters without spaces.
                      </FieldDescription>
                    </Field>
                  ) : null}

                  <Field>
                    <FieldLabel htmlFor="token-expiry">Expiration</FieldLabel>
                    <SelectField
                      id="token-expiry"
                      value={expiry}
                      onValueChange={(v) =>
                        setExpiry((v as ExpiryPreset) || "never")
                      }
                      options={[
                        { value: "never", label: "Never expires" },
                        { value: "30d", label: "30 days" },
                        { value: "90d", label: "90 days" },
                        { value: "365d", label: "1 year" },
                      ]}
                    />
                  </Field>
                </>
              ) : (
                <Field orientation="horizontal">
                  <FieldLabel htmlFor="token-enabled">Active</FieldLabel>
                  <Switch
                    id="token-enabled"
                    checked={enabled}
                    onCheckedChange={setEnabled}
                  />
                </Field>
              )}

              <Field>
                <FieldLabel htmlFor="token-note">
                  Note{" "}
                  <span className="font-normal text-muted-foreground">
                    optional
                  </span>
                </FieldLabel>
                <Textarea
                  id="token-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </Field>

              {formError ? <FieldError>{formError}</FieldError> : null}
            </FieldGroup>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={saving}>
                {editing ? "Save changes" : "Create token"}
              </ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-time secret reveal dialog */}
      <Dialog
        open={Boolean(revealed)}
        onOpenChange={(open) => {
          if (!open) setRevealed(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save your token now</DialogTitle>
            <DialogDescription>
              This is the only time the plaintext value for{" "}
              <span className="font-medium text-foreground">
                {revealed?.name}
              </span>{" "}
              will be shown.
            </DialogDescription>
          </DialogHeader>

          {revealed ? (
            <div className="grid gap-4">
              <SecretField
                id="revealed-token"
                value={revealed.secret}
                label="API token"
              />
              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    Usage headers
                  </span>
                  <CopyButton
                    value={`Authorization: Bearer ${revealed.secret}`}
                    label="Copy Bearer header"
                  />
                </div>
                <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground ring-1 ring-card-edge">
                  {`Authorization: Bearer ${revealed.secret}\nAegis-Token: ${revealed.secret}`}
                </pre>
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button onClick={() => setRevealed(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={deleting ? `Delete token ${deleting.name}?` : "Delete token?"}
        description="This immediately revokes token authentication across all assigned projects."
        action="Delete token"
        onConfirm={confirmDelete}
      />
    </PageFrame>
  )
}
