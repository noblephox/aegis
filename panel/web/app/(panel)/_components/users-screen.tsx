"use client"

import { useCallback, useMemo, useState } from "react"
import {
  DicesIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"

import { ActionButton } from "@/components/kit/action-button"
import { ConfirmDialog } from "@/components/kit/confirm-dialog"
import { CopyButton } from "@/components/kit/copy-button"
import { DataTable, type Columns } from "@/components/kit/data-table"
import { FilterBar } from "@/components/kit/filter-bar"
import { Freshness } from "@/components/kit/freshness"
import { PageFrame } from "@/components/kit/page-frame"
import { PageHeader } from "@/components/kit/page-header"
import { RowMenu, type RowMenuItem } from "@/components/kit/row-menu"
import { SearchInput } from "@/components/kit/search-input"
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
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { aegisApi, type UserRecord } from "@/lib/aegis-api"
import { ACCOUNT_STATUS } from "@/lib/aegis-statuses"
import { describeError } from "@/lib/api"
import { num } from "@/lib/format"

function generatePassword(): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_"
  const bytes = new Uint8Array(22)
  crypto.getRandomValues(bytes)
  let out = ""
  for (const b of bytes) {
    out += alphabet[b % alphabet.length]
  }
  return out
}

export function UsersScreen({
  initial,
  initialAt,
}: {
  initial: UserRecord[]
  initialAt: number
}) {
  const [users, setUsers] = useState(initial)
  const [updatedAt, setUpdatedAt] = useState(initialAt)
  const [refreshing, setRefreshing] = useState(false)
  const [search, setSearch] = useState("")

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<UserRecord | null>(null)
  const [name, setName] = useState("")
  const [login, setLogin] = useState("")
  const [password, setPassword] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [note, setNote] = useState("")
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [deleting, setDeleting] = useState<UserRecord | null>(null)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await aegisApi.users()
      setUsers(next.users)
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
    setLogin("")
    setPassword("")
    setEnabled(true)
    setNote("")
    setFormError(null)
    setDialogOpen(true)
  }

  const openEdit = useCallback((u: UserRecord) => {
    setEditing(u)
    setName(u.name)
    setLogin(u.login)
    setPassword("")
    setEnabled(u.enabled)
    setNote(u.note)
    setFormError(null)
    setDialogOpen(true)
  }, [])

  const saveUser = async () => {
    setFormError(null)
    if (!name.trim() || !login.trim()) {
      setFormError("Name and login are required.")
      return
    }
    if (!editing && password.length < 8) {
      setFormError("Password must be at least 8 characters.")
      return
    }
    if (editing && password.length > 0 && password.length < 8) {
      setFormError("New password must be at least 8 characters.")
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await aegisApi.updateUser(editing.id, {
          name: name.trim(),
          login: login.trim(),
          password: password || undefined,
          enabled,
          note: note.trim(),
        })
        toast.add({ title: `Updated user ${login.trim()}`, type: "success" })
      } else {
        await aegisApi.createUser({
          name: name.trim(),
          login: login.trim(),
          password,
          enabled,
          note: note.trim(),
        })
        toast.add({ title: `Created user ${login.trim()}`, type: "success" })
      }
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      setFormError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const toggleEnabled = useCallback(
    async (u: UserRecord) => {
      try {
        await aegisApi.updateUser(u.id, {
          name: u.name,
          login: u.login,
          enabled: !u.enabled,
          note: u.note,
        })
        toast.add({
          title: u.enabled ? `Disabled ${u.login}` : `Enabled ${u.login}`,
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
    await aegisApi.deleteUser(deleting.id)
    toast.add({ title: `Deleted user ${deleting.login}`, type: "success" })
    setDeleting(null)
    await refresh()
  }, [deleting, refresh])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.login.toLowerCase().includes(q) ||
        u.note.toLowerCase().includes(q)
    )
  }, [users, search])

  const columns = useMemo<Columns<UserRecord>>(
    () => [
      {
        accessorKey: "name",
        header: "User",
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
        accessorKey: "login",
        header: "Login",
        meta: { width: "w-44" },
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs">
            {row.original.login}
          </span>
        ),
      },
      {
        accessorKey: "enabled",
        header: "Status",
        meta: { width: "w-28" },
        cell: ({ row }) => (
          <StatusBadge
            look={
              row.original.enabled
                ? ACCOUNT_STATUS.active
                : ACCOUNT_STATUS.disabled
            }
          />
        ),
      },
      {
        accessorKey: "project_count",
        header: "Projects",
        meta: { width: "w-24", align: "end" },
        cell: ({ row }) => num(row.original.project_count),
      },
      {
        accessorKey: "last_auth_at",
        header: "Last auth",
        meta: { width: "w-36" },
        cell: ({ row }) => <Time iso={row.original.last_auth_at} />,
      },
      {
        id: "actions",
        header: "",
        meta: { width: "w-14", align: "end" },
        enableSorting: false,
        cell: ({ row }) => {
          const u = row.original
          const items: RowMenuItem[] = [
            {
              label: "Edit / reset password",
              icon: PencilIcon,
              onSelect: () => openEdit(u),
            },
            {
              label: u.enabled ? "Disable user" : "Enable user",
              icon: PowerIcon,
              onSelect: () => toggleEnabled(u),
            },
            {
              label: "Delete user",
              icon: Trash2Icon,
              destructive: "dialog",
              onSelect: () => setDeleting(u),
            },
          ]
          return <RowMenu label={`Actions for ${u.login}`} items={items} />
        },
      },
    ],
    [openEdit, toggleEnabled]
  )

  return (
    <PageFrame>
      <PageHeader
        title="Users"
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
            New user
          </Button>
        }
      />

      <DataTable
        data={filtered}
        columns={columns}
        getRowId={(u) => u.id}
        loading={refreshing}
        filters={
          <FilterBar
            active={search.trim() ? 1 : 0}
            onClear={() => setSearch("")}
            search={
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter users by name or login..."
                aria-label="Filter users"
              />
            }
          />
        }
        empty={
          <EmptyState
            icon={UsersIcon}
            title="No users yet"
            description="Create a login and password account to grant HTTP Basic Auth access to projects."
            action={
              <Button onClick={openCreate}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                New user
              </Button>
            }
          />
        }
      />

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void saveUser()
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>
                {editing ? `Edit ${editing.login}` : "New user"}
              </DialogTitle>
              <DialogDescription>
                Credentials authenticate via HTTP Basic Auth and are hashed with Argon2id.
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="user-name">Name</FieldLabel>
                <Input
                  id="user-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="user-login">Login</FieldLabel>
                <Input
                  id="user-login"
                  className="font-mono"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  required
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="user-password">
                  {editing ? "New password" : "Password"}{" "}
                  {editing ? (
                    <span className="font-normal text-muted-foreground">
                      optional
                    </span>
                  ) : null}
                </FieldLabel>
                <div className="flex items-center gap-2">
                  <Input
                    id="user-password"
                    type="text"
                    className="font-mono"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    required={!editing}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPassword(generatePassword())}
                  >
                    <DicesIcon data-icon="inline-start" aria-hidden />
                    Generate
                  </Button>
                  {password ? (
                    <CopyButton value={password} label="Copy password" />
                  ) : null}
                </div>
                <FieldDescription>
                  {editing
                    ? "Leave empty to keep the current password."
                    : "Minimum 8 characters."}
                </FieldDescription>
              </Field>

              <Field orientation="horizontal">
                <FieldLabel htmlFor="user-enabled">Enabled</FieldLabel>
                <Switch
                  id="user-enabled"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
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
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={saving}>
                {editing ? "Save changes" : "Create user"}
              </ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={deleting ? `Delete user ${deleting.login}?` : "Delete user?"}
        description="This immediately revokes Basic Auth access for this user across all projects."
        action="Delete user"
        onConfirm={confirmDelete}
      />
    </PageFrame>
  )
}
