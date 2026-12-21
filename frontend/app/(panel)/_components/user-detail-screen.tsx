"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  LogOutIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  SaveIcon,
  ShieldCheckIcon,
  ShuffleIcon,
  Trash2Icon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { SetCrumb } from "@/components/kit/crumbs";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { CappedList } from "@/components/kit/capped-list";
import { CardGrid, CardStack } from "@/components/kit/layout";
import { MultiSelect } from "@/components/kit/multi-select";
import { NumberField } from "@/components/kit/number-field";
import { PageHeader } from "@/components/kit/page-header";
import { SecretField } from "@/components/kit/secret-field";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { browserLabel } from "@/lib/browser-label";
import { userLockout, type OperatorContext } from "@/lib/lockout";
import { Time } from "@/components/kit/time";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  CARD_BLEED,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  type AegisGroup,
  type AegisUser,
  type IssuedMTLSResponse,
  type IssuedTokenResponse,
  type SSOSession,
} from "@/lib/aegis-api";

const ACCOUNT = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

const CRED = defineStatuses({
  active: { tone: "ok", label: "Active" },
  off: { tone: "neutral", label: "Not set" },
});

const PW_LOWER = "abcdefghijkmnopqrstuvwxyz";
const PW_UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const PW_DIGITS = "23456789";
const PW_SYMBOLS = "!@#$%^&*-_=+?";
const PW_ALL = PW_LOWER + PW_UPPER + PW_DIGITS + PW_SYMBOLS;

function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / max) * max;
  let v = 0;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return v % max;
}

function generateRandomPassword(length = 32): string {
  const chars: string[] = [
    PW_LOWER[randomIndex(PW_LOWER.length)],
    PW_UPPER[randomIndex(PW_UPPER.length)],
    PW_DIGITS[randomIndex(PW_DIGITS.length)],
    PW_SYMBOLS[randomIndex(PW_SYMBOLS.length)],
  ];
  while (chars.length < length) {
    chars.push(PW_ALL[randomIndex(PW_ALL.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function triggerDownload(filename: string, bytes: Uint8Array, mime: string) {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  const blob = new Blob([buf], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function attempt(fn: () => Promise<unknown>, fallback: string) {
  try {
    await fn();
  } catch (err) {
    toast.add({
      type: "error",
      title: err instanceof Error && err.message ? err.message : fallback,
    });
  }
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function UserDetailScreen({
  initialUser,
  initialSessions,
  availableGroups,
  operator,
}: {
  initialUser: AegisUser;
  initialSessions: SSOSession[];
  availableGroups: AegisGroup[];
  /** The signed-in operator, for the self-lockout checks. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const [user, setUser] = useState(initialUser);
  const [sessions, setSessions] = useState(initialSessions);

  // Profile fields
  const [groups, setGroups] = useState<string[]>(initialUser.groups);
  const [enabled, setEnabled] = useState(initialUser.enabled);
  const [disableOpen, setDisableOpen] = useState(false);
  const [profileLockout, setProfileLockout] = useState<string[] | null>(null);
  const [note, setNote] = useState(initialUser.note);

  const [prevInitial, setPrevInitial] = useState({
    user: initialUser,
    sessions: initialSessions,
  });
  if (prevInitial.user !== initialUser) {
    const profileUntouched =
      note === user.note &&
      [...groups].sort().join("\0") === [...user.groups].sort().join("\0");
    setPrevInitial((p) => ({ ...p, user: initialUser }));
    setUser(initialUser);
    setEnabled(initialUser.enabled);
    if (profileUntouched) {
      setGroups(initialUser.groups);
      setNote(initialUser.note);
    }
  }
  if (prevInitial.sessions !== initialSessions) {
    setPrevInitial((p) => ({ ...p, sessions: initialSessions }));
    setSessions(initialSessions);
  }

  const groupOptions = useMemo(
    () => availableGroups.map((g) => ({ value: g.name, label: g.name })),
    [availableGroups],
  );

  // Modal state (zero layout shift on the page behind)
  const [credModal, setCredModal] = useState<"mtls" | "token" | "sso" | null>(
    null,
  );
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [credBusy, setCredBusy] = useState(false);

  // mTLS dialog state
  const [mtlsDays, setMtlsDays] = useState<number | null>(90);
  const [mtlsPasswordless, setMtlsPasswordless] = useState(false);
  const [issuedMTLS, setIssuedMTLS] = useState<IssuedMTLSResponse | null>(null);
  const [downloadedFiles, setDownloadedFiles] = useState<
    Record<string, boolean>
  >({});

  // Token dialog state
  const [customToken, setCustomToken] = useState("");
  const [tokenExpDays, setTokenExpDays] = useState<number | null>(0);
  const [issuedToken, setIssuedToken] = useState<IssuedTokenResponse | null>(
    null,
  );

  // SSO dialog state
  const [ssoPassword, setSsoPassword] = useState("");
  const [showSsoPassword, setShowSsoPassword] = useState(false);
  const [savedSsoPassword, setSavedSsoPassword] = useState<string | null>(null);

  // Destructive confirms
  const [confirmKind, setConfirmKind] = useState<
    "user" | "mtls" | "token" | "sso" | null
  >(null);

  async function reloadUserOnly() {
    const data = await aegisApi.userGet(user.username);
    setUser(data.user);
    setSessions(data.sessions);
    setEnabled(data.user.enabled);
  }

  async function setAccountEnabled(next: boolean) {
    const res = await aegisApi.userUpdate(user.username, { enabled: next });
    setUser(res.user);
    setEnabled(res.user.enabled);
    if (!res.user.enabled) setSessions([]);
    toast.add({
      type: "success",
      title: res.user.enabled
        ? `Enabled ${res.user.username}`
        : `Disabled ${res.user.username}`,
    });
  }

  async function saveProfile(confirmed = false) {
    const lockout = userLockout(operator, user.username, {
      kind: "groups",
      groups,
    });
    if (!confirmed && lockout.length > 0) {
      setProfileLockout(lockout);
      return;
    }
    const res = await aegisApi.userUpdate(user.username, {
      groups,
      note: note.trim(),
    });
    setUser(res.user);
    setGroups(res.user.groups);
    toast.add({
      type: "success",
      title: `Saved profile for ${res.user.username}`,
    });
  }

  function openCredModal(kind: "mtls" | "token" | "sso") {
    setModalErr(null);
    if (kind === "mtls") {
      setMtlsDays(90);
      setMtlsPasswordless(false);
      setIssuedMTLS(null);
      setDownloadedFiles({});
    } else if (kind === "token") {
      setCustomToken("");
      setTokenExpDays(0);
      setIssuedToken(null);
    } else {
      setSsoPassword("");
      setShowSsoPassword(false);
      setSavedSsoPassword(null);
    }
    setCredModal(kind);
  }

  const credSubmitBusy = useRef(false);

  function resetCredModalState(kind: "mtls" | "token" | "sso") {
    if (kind === "mtls") {
      setIssuedMTLS(null);
      setDownloadedFiles({});
    } else if (kind === "token") {
      setIssuedToken(null);
    } else {
      setSsoPassword("");
      setShowSsoPassword(false);
      setSavedSsoPassword(null);
    }
    if (credModal === null) {
      setModalErr(null);
    }
  }

  async function submitMTLS() {
    if (credSubmitBusy.current) return;
    credSubmitBusy.current = true;
    setCredBusy(true);
    setModalErr(null);
    const rotate = Boolean(user.mtls);
    const rawDays = mtlsDays ?? 90;
    const days =
      Number.isFinite(rawDays) && rawDays >= 1 ? Math.round(rawDays) : 90;
    try {
      const res = rotate
        ? await aegisApi.userMTLSRotate(user.username, {
            days,
            passwordless: mtlsPasswordless,
          })
        : await aegisApi.userMTLSIssue(user.username, {
            days,
            passwordless: mtlsPasswordless,
          });
      setIssuedMTLS(res);
      setUser(res.user);
      toast.add({
        type: "success",
        title: rotate
          ? "Rotated mTLS certificate (previous cert revoked)."
          : "Issued mTLS certificate.",
      });
    } catch (err) {
      setModalErr(
        err instanceof Error && err.message
          ? err.message
          : "Could not issue certificate.",
      );
    } finally {
      credSubmitBusy.current = false;
      setCredBusy(false);
    }
  }

  async function submitToken() {
    if (credSubmitBusy.current) return;
    credSubmitBusy.current = true;
    setCredBusy(true);
    setModalErr(null);
    const rotate = Boolean(user.token);
    const rawExp = tokenExpDays ?? 0;
    const expiresDays =
      Number.isFinite(rawExp) && rawExp > 0 ? Math.round(rawExp) : 0;
    const opts = {
      custom_token: customToken.trim() || undefined,
      expires_days: expiresDays > 0 ? expiresDays : undefined,
    };
    try {
      const res = rotate
        ? await aegisApi.userTokenRotate(user.username, opts)
        : await aegisApi.userTokenIssue(user.username, opts);
      setIssuedToken(res);
      setUser(res.user);
      setCustomToken("");
      toast.add({
        type: "success",
        title: rotate
          ? "Rotated API token (previous token revoked)."
          : "Issued API token.",
      });
    } catch (err) {
      setModalErr(
        err instanceof Error && err.message
          ? err.message
          : "Could not issue token.",
      );
    } finally {
      credSubmitBusy.current = false;
      setCredBusy(false);
    }
  }

  async function submitSSO() {
    if (credSubmitBusy.current) return;
    setModalErr(null);
    if (ssoPassword.length < 8) {
      setModalErr("Password must be at least 8 characters.");
      return;
    }
    credSubmitBusy.current = true;
    setCredBusy(true);
    const chosen = ssoPassword;
    try {
      const res = await aegisApi.userSSOSetPassword(user.username, chosen);
      setUser(res.user);
      setSessions([]);
      setSavedSsoPassword(chosen);
      setSsoPassword("");
      toast.add({
        type: "success",
        title: user.sso
          ? "Rotated SSO password (existing sessions signed out)."
          : "Enabled SSO login.",
      });
    } catch (err) {
      setModalErr(
        err instanceof Error && err.message
          ? err.message
          : "Could not update password.",
      );
    } finally {
      credSubmitBusy.current = false;
      setCredBusy(false);
    }
  }

  async function revokeSessions() {
    const res = await aegisApi.userSessionsRevoke(user.username);
    setSessions([]);
    setUser((prev) => ({ ...prev, active_sessions: 0 }));
    toast.add({
      type: "success",
      title: `Revoked ${res.revoked} active SSO session(s).`,
    });
    void reloadUserOnly().catch(() => {});
  }

  function downloadBundleFile(
    key: string,
    filename: string,
    bytes: Uint8Array,
    mime: string,
  ) {
    triggerDownload(filename, bytes, mime);
    setDownloadedFiles((prev) => ({ ...prev, [key]: true }));
  }

  const confirmLockout =
    confirmKind === null
      ? []
      : userLockout(
          operator,
          user.username,
          confirmKind === "user"
            ? { kind: "delete" }
            : { kind: "revoke", method: confirmKind },
        );

  return (
    <>
      <SetCrumb segment={user.username} label={user.username} />
      <PageHeader
        title={user.username}
        mono
        back={{ href: "/users", label: "Users" }}
        meta={
          <StatusBadge look={enabled ? ACCOUNT.enabled : ACCOUNT.disabled} />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline-danger"
              onClick={() => setConfirmKind("user")}
            >
              <Trash2Icon aria-hidden />
              Delete
            </Button>
            {enabled ? (
              <Button variant="outline" onClick={() => setDisableOpen(true)}>
                <PauseIcon aria-hidden />
                Disable
              </Button>
            ) : (
              <ActionButton
                variant="outline"
                icon={<PlayIcon aria-hidden />}
                onAction={() =>
                  attempt(
                    () => setAccountEnabled(true),
                    "Could not enable account.",
                  )
                }
              >
                Enable
              </ActionButton>
            )}
          </div>
        }
      />

      <CardStack>
        <Card>
          <CardHeader>
            <CardTitle as="h2">Profile & groups</CardTitle>
            <CardDescription>
              Group changes take effect immediately on the next request.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field>
              <FieldLabel id="u-groups-label" htmlFor="u-groups">
                Groups
              </FieldLabel>
              <MultiSelect
                id="u-groups"
                labelledBy="u-groups-label"
                icon={<LayersIcon aria-hidden />}
                noun="groups"
                placeholder="No groups"
                options={groupOptions}
                value={groups}
                onChange={setGroups}
                disabled={groupOptions.length === 0}
              />
              <FieldDescription>
                {groupOptions.length === 0
                  ? "No groups defined yet. Create groups under Control Plane → Groups first."
                  : "A user with no groups cannot access any protected project."}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="u-note">Note</FieldLabel>
              <Input
                id="u-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional description"
              />
            </Field>
          </CardContent>
          <CardFooter>
            <ActionButton
              icon={<SaveIcon aria-hidden />}
              onAction={() =>
                attempt(() => saveProfile(), "Could not save profile.")
              }
            >
              Save profile
            </ActionButton>
          </CardFooter>
        </Card>

        {/* The three cards show the same rows whether or not the credential is
          set, so they stay level. What grows (sessions) is a card below. */}
        <CardGrid cols={3} min="19rem">
          {/* 1. mTLS Card (0..1) */}
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="flex items-center gap-2">
                <ShieldCheckIcon className="size-4 shrink-0" aria-hidden />
                mTLS certificate
              </CardTitle>
              <CardDescription>At most one active client cert.</CardDescription>
              <CardAction>
                <StatusBadge look={user.mtls ? CRED.active : CRED.off} />
              </CardAction>
            </CardHeader>
            <CardContent className="flex-1">
              <DefinitionList columns={2}>
                <Definition label="Serial" mono={Boolean(user.mtls)} span>
                  {user.mtls ? user.mtls.serial.slice(0, 16) : "—"}
                </Definition>
                <Definition label="Expires">
                  <Time iso={user.mtls?.not_after} mode="day" />
                </Definition>
                <Definition label="Last used">
                  <Time
                    iso={user.mtls?.last_used_at}
                    mode="ago"
                    empty={user.mtls ? "Never" : "—"}
                  />
                </Definition>
              </DefinitionList>
            </CardContent>
            <CardFooter className="mt-auto gap-2">
              <Button variant="outline" onClick={() => openCredModal("mtls")}>
                <RotateCwIcon aria-hidden />
                {user.mtls ? "Rotate cert" : "Issue cert"}
              </Button>
              {user.mtls ? (
                <Button
                  variant="outline-danger"
                  onClick={() => setConfirmKind("mtls")}
                >
                  Revoke
                </Button>
              ) : null}
            </CardFooter>
          </Card>

          {/* 2. API Token Card (0..1) */}
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="flex items-center gap-2">
                <KeyRoundIcon className="size-4 shrink-0" aria-hidden />
                API token
              </CardTitle>
              <CardDescription>
                Bearer, Aegis-Token, or Basic auth.
              </CardDescription>
              <CardAction>
                <StatusBadge look={user.token ? CRED.active : CRED.off} />
              </CardAction>
            </CardHeader>
            <CardContent className="flex-1">
              <DefinitionList columns={2}>
                <Definition label="Prefix" mono={Boolean(user.token)} span>
                  {user.token ? `${user.token.prefix}_••••` : "—"}
                </Definition>
                <Definition label="Expires">
                  <Time
                    iso={user.token?.expires_at}
                    mode="day"
                    empty={user.token ? "Never" : "—"}
                  />
                </Definition>
                <Definition label="Last used">
                  <Time
                    iso={user.token?.last_used_at}
                    mode="ago"
                    empty={user.token ? "Never" : "—"}
                  />
                </Definition>
              </DefinitionList>
            </CardContent>
            <CardFooter className="mt-auto gap-2">
              <Button variant="outline" onClick={() => openCredModal("token")}>
                <RotateCwIcon aria-hidden />
                {user.token ? "Rotate token" : "Issue token"}
              </Button>
              {user.token ? (
                <Button
                  variant="outline-danger"
                  onClick={() => setConfirmKind("token")}
                >
                  Revoke
                </Button>
              ) : null}
            </CardFooter>
          </Card>

          {/* 3. SSO Login Card (0..1) */}
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="flex items-center gap-2">
                <LockIcon className="size-4 shrink-0" aria-hidden />
                SSO login
              </CardTitle>
              <CardDescription>One password for all SSO apps.</CardDescription>
              <CardAction>
                <StatusBadge look={user.sso ? CRED.active : CRED.off} />
              </CardAction>
            </CardHeader>
            <CardContent className="flex-1">
              <DefinitionList columns={2}>
                <Definition label="Active sessions" span>
                  {user.sso ? (
                    <span className="tabular-nums">{sessions.length}</span>
                  ) : (
                    "—"
                  )}
                </Definition>
                <Definition label="Password set">
                  <Time iso={user.sso?.updated_at} mode="ago" />
                </Definition>
                <Definition label="Last login">
                  <Time
                    iso={user.sso?.last_auth_at}
                    mode="ago"
                    empty={user.sso ? "Never" : "—"}
                  />
                </Definition>
              </DefinitionList>
            </CardContent>
            <CardFooter className="mt-auto gap-2">
              <Button variant="outline" onClick={() => openCredModal("sso")}>
                <RotateCwIcon aria-hidden />
                {user.sso ? "Change password" : "Set password"}
              </Button>
              {user.sso ? (
                <Button
                  variant="outline-danger"
                  onClick={() => setConfirmKind("sso")}
                >
                  Disable
                </Button>
              ) : null}
            </CardFooter>
          </Card>
        </CardGrid>

        {sessions.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle as="h2">Active SSO sessions</CardTitle>
              <CardDescription>
                Browsers where {user.username} is signed in now.
              </CardDescription>
              <CardAction>
                <ActionButton
                  variant="outline"
                  icon={<LogOutIcon aria-hidden />}
                  onAction={() =>
                    attempt(revokeSessions, "Could not sign out sessions.")
                  }
                >
                  Sign out all
                </ActionButton>
              </CardAction>
            </CardHeader>
            <CardContent>
              <div className={CARD_BLEED}>
                <CappedList
                  items={sessions}
                  cap={5}
                  noun="sessions"
                  variant="plain"
                  className="divide-y divide-border"
                  getKey={(s) => s.id}
                  renderItem={(s) => (
                    <Item variant="row">
                      <ItemContent>
                        <ItemTitle title={s.user_agent || undefined}>
                          {browserLabel(s.user_agent)}
                        </ItemTitle>
                        <ItemDescription>
                          <span className="font-mono" translate="no">
                            {s.ip || "—"}
                          </span>{" "}
                          · seen <Time iso={s.last_seen_at} mode="ago" /> ·
                          expires <Time iso={s.expires_at} mode="day" />
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  )}
                />
              </div>
            </CardContent>
          </Card>
        ) : null}
      </CardStack>

      {/* mTLS Issue / Rotate & Reveal Dialog */}
      <Dialog
        open={credModal === "mtls"}
        onOpenChange={(open) => {
          if (!open && credBusy) return;
          if (!open) setCredModal(null);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) resetCredModalState("mtls");
        }}
      >
        <DialogContent>
          {issuedMTLS ? (
            <>
              <DialogHeader>
                <DialogTitle>Certificate bundle ready</DialogTitle>
                <DialogDescription>
                  Download now — the private key is never stored on the server.
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                {issuedMTLS.p12_password ? (
                  <Field>
                    <FieldLabel htmlFor="issued-p12-pass">
                      P12 import password
                    </FieldLabel>
                    <SecretField
                      id="issued-p12-pass"
                      value={issuedMTLS.p12_password}
                      label="P12 import password"
                    />
                  </Field>
                ) : null}
                <Field>
                  <FieldLabel>Download files</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      onClick={() =>
                        downloadBundleFile(
                          "p12",
                          `${user.username}.p12`,
                          base64ToBytes(issuedMTLS.p12_base64),
                          "application/x-pkcs12",
                        )
                      }
                    >
                      {downloadedFiles.p12 ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <DownloadIcon aria-hidden />
                      )}
                      {user.username}.p12
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        downloadBundleFile(
                          "crt",
                          `${user.username}.crt`,
                          new TextEncoder().encode(issuedMTLS.cert_pem),
                          "application/x-pem-file",
                        )
                      }
                    >
                      {downloadedFiles.crt ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <DownloadIcon aria-hidden />
                      )}
                      .crt
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        downloadBundleFile(
                          "key",
                          `${user.username}.key`,
                          new TextEncoder().encode(issuedMTLS.key_pem),
                          "application/x-pem-file",
                        )
                      }
                    >
                      {downloadedFiles.key ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <DownloadIcon aria-hidden />
                      )}
                      .key
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        downloadBundleFile(
                          "ca",
                          "ca.pem",
                          new TextEncoder().encode(issuedMTLS.ca_pem),
                          "application/x-pem-file",
                        )
                      }
                    >
                      {downloadedFiles.ca ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <DownloadIcon aria-hidden />
                      )}
                      ca.pem
                    </Button>
                  </div>
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button onClick={() => setCredModal(null)}>Done</Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault();
                void submitMTLS();
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {user.mtls
                    ? "Rotate mTLS certificate"
                    : "Issue mTLS certificate"}
                </DialogTitle>
                <DialogDescription>
                  {user.mtls
                    ? `Issuing a new certificate immediately revokes ${user.username}'s current certificate.`
                    : `Generate a client certificate signed by this server's Root CA for ${user.username}.`}
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                {modalErr ? (
                  <Alert variant="destructive">
                    <AlertDescription>{modalErr}</AlertDescription>
                  </Alert>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="dlg-mtls-days">Validity</FieldLabel>
                  <NumberField
                    id="dlg-mtls-days"
                    value={mtlsDays}
                    onValueChange={setMtlsDays}
                    min={1}
                    max={3650}
                    step={1}
                    unit="days"
                  />
                </Field>
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="dlg-mtls-pwless">
                      Passwordless .p12
                    </FieldLabel>
                    <FieldDescription>
                      Omit the import passphrase on the PKCS#12 bundle.
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="dlg-mtls-pwless"
                    checked={mtlsPasswordless}
                    onCheckedChange={setMtlsPasswordless}
                  />
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={credBusy}
                  onClick={() => setCredModal(null)}
                >
                  Cancel
                </Button>
                <ActionButton
                  type="submit"
                  icon={<RotateCwIcon aria-hidden />}
                  busy={credBusy}
                >
                  {user.mtls ? "Rotate cert" : "Issue cert"}
                </ActionButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* API Token Issue / Rotate & Reveal Dialog */}
      <Dialog
        open={credModal === "token"}
        onOpenChange={(open) => {
          if (!open && credBusy) return;
          if (!open) setCredModal(null);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) resetCredModalState("token");
        }}
      >
        <DialogContent>
          {issuedToken ? (
            <>
              <DialogHeader>
                <DialogTitle>API token ready</DialogTitle>
                <DialogDescription>
                  Copy this token now — it is hashed on the server and cannot be
                  shown again.
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                <Field>
                  <FieldLabel htmlFor="issued-api-token">API token</FieldLabel>
                  <SecretField
                    id="issued-api-token"
                    value={issuedToken.token}
                    label="API token"
                  />
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button onClick={() => setCredModal(null)}>Done</Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault();
                void submitToken();
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {user.token ? "Rotate API token" : "Issue API token"}
                </DialogTitle>
                <DialogDescription>
                  {user.token
                    ? `Rotating immediately invalidates ${user.username}'s current token.`
                    : `Create an API token for ${user.username} (accepted via Bearer, Aegis-Token, or Basic auth).`}
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                {modalErr ? (
                  <Alert variant="destructive">
                    <AlertDescription>{modalErr}</AlertDescription>
                  </Alert>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="dlg-tok-custom" optional>
                    Custom token
                  </FieldLabel>
                  <Input
                    id="dlg-tok-custom"
                    value={customToken}
                    onChange={(e) => setCustomToken(e.target.value)}
                    placeholder="Leave blank to auto-generate"
                    autoComplete="off"
                    data-1p-ignore=""
                    data-lpignore="true"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="dlg-tok-exp" optional>
                    Expiry
                  </FieldLabel>
                  <NumberField
                    id="dlg-tok-exp"
                    value={tokenExpDays}
                    onValueChange={setTokenExpDays}
                    min={0}
                    max={3650}
                    step={1}
                    unit="days"
                  />
                  <FieldDescription>0 means never expires.</FieldDescription>
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={credBusy}
                  onClick={() => setCredModal(null)}
                >
                  Cancel
                </Button>
                <ActionButton
                  type="submit"
                  icon={<RotateCwIcon aria-hidden />}
                  busy={credBusy}
                >
                  {user.token ? "Rotate token" : "Issue token"}
                </ActionButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* SSO Password Set / Rotate & Reveal Dialog */}
      <Dialog
        open={credModal === "sso"}
        onOpenChange={(open) => {
          if (!open && credBusy) return;
          if (!open) setCredModal(null);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) resetCredModalState("sso");
        }}
      >
        <DialogContent>
          {savedSsoPassword ? (
            <>
              <DialogHeader>
                <DialogTitle>SSO password updated</DialogTitle>
                <DialogDescription>
                  Copy this password now if you need to hand it to{" "}
                  {user.username} — it cannot be retrieved later.
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                <Field>
                  <FieldLabel htmlFor="issued-sso-pass">
                    SSO password
                  </FieldLabel>
                  <SecretField
                    id="issued-sso-pass"
                    value={savedSsoPassword}
                    label="SSO password"
                  />
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button onClick={() => setCredModal(null)}>Done</Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault();
                void submitSSO();
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {user.sso ? "Rotate SSO password" : "Enable SSO login"}
                </DialogTitle>
                <DialogDescription>
                  {user.sso
                    ? `Updating the password immediately signs out all active SSO sessions for ${user.username}.`
                    : `Set an SSO password for ${user.username} to sign in through the SSO portal.`}
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
                {modalErr ? (
                  <Alert variant="destructive">
                    <AlertDescription>{modalErr}</AlertDescription>
                  </Alert>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="dlg-sso-pw">Password</FieldLabel>
                  <div className="flex items-center gap-2">
                    <InputGroup className="flex-1">
                      <InputGroupInput
                        id="dlg-sso-pw"
                        type={showSsoPassword ? "text" : "password"}
                        value={ssoPassword}
                        onChange={(e) => {
                          setSsoPassword(e.target.value);
                          if (modalErr) setModalErr(null);
                        }}
                        placeholder="At least 8 characters"
                        autoComplete="new-password"
                        className={
                          showSsoPassword ? "font-mono text-xs" : undefined
                        }
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label={
                            showSsoPassword ? "Hide password" : "Show password"
                          }
                          onClick={() => setShowSsoPassword((v) => !v)}
                        >
                          {showSsoPassword ? (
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
                      onClick={() => {
                        setSsoPassword(generateRandomPassword(32));
                        setShowSsoPassword(true);
                        if (modalErr) setModalErr(null);
                      }}
                    >
                      <ShuffleIcon aria-hidden />
                      Generate
                    </Button>
                  </div>
                  <FieldDescription>
                    At least 8 characters. Generate fills a 32-character random
                    password.
                  </FieldDescription>
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={credBusy}
                  onClick={() => setCredModal(null)}
                >
                  Cancel
                </Button>
                <ActionButton type="submit" busy={credBusy}>
                  {user.sso ? "Change password" : "Set password"}
                </ActionButton>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={profileLockout !== null}
        onOpenChange={(open) => {
          if (!open) setProfileLockout(null);
        }}
        title={`Save groups for ${user.username}?`}
        description={
          <LockoutNote reasons={profileLockout ?? []}>
            Group changes take effect on the next request.
          </LockoutNote>
        }
        typeToConfirm={user.username}
        action="Save anyway"
        onConfirm={async () => {
          await saveProfile(true);
        }}
      />
      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title={`Disable ${user.username}?`}
        description={
          <LockoutNote
            reasons={userLockout(operator, user.username, { kind: "disable" })}
          >
            Every credential stops working and active SSO sessions are signed
            out. Groups and credentials are kept, so enabling the account
            restores access.
          </LockoutNote>
        }
        typeToConfirm={
          userLockout(operator, user.username, { kind: "disable" }).length
            ? user.username
            : undefined
        }
        action="Disable account"
        onConfirm={async () => {
          await setAccountEnabled(false);
        }}
      />
      <ConfirmDialog
        open={confirmKind !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmKind(null);
        }}
        destructive
        title={
          confirmKind === "user"
            ? `Delete ${user.username}?`
            : confirmKind === "mtls"
              ? `Revoke mTLS certificate for ${user.username}?`
              : confirmKind === "token"
                ? `Revoke API token for ${user.username}?`
                : `Disable SSO login for ${user.username}?`
        }
        description={
          <LockoutNote reasons={confirmLockout}>
            {confirmKind === "user"
              ? "Deletes this user and immediately revokes all credentials and active sessions."
              : confirmKind === "mtls"
                ? "Immediately invalidates this user's client certificate across all active connections."
                : confirmKind === "token"
                  ? "Immediately invalidates this user's API token."
                  : "Removes this user's SSO password and signs out all active browser sessions."}
          </LockoutNote>
        }
        typeToConfirm={confirmLockout.length ? user.username : undefined}
        action={
          confirmKind === "user"
            ? "Delete user"
            : confirmKind === "sso"
              ? "Disable SSO"
              : "Revoke"
        }
        onConfirm={async () => {
          const kind = confirmKind;
          if (kind === "user") {
            await aegisApi.userDelete(user.username);
            toast.add({
              type: "success",
              title: `Deleted user ${user.username}`,
            });
            router.push("/users");
            return;
          }
          if (kind === "mtls") {
            await aegisApi.userMTLSRevoke(user.username);
            setUser((prev) => ({ ...prev, mtls: null }));
            toast.add({ type: "success", title: "Revoked mTLS certificate." });
          } else if (kind === "token") {
            await aegisApi.userTokenRevoke(user.username);
            setUser((prev) => ({ ...prev, token: null }));
            toast.add({ type: "success", title: "Revoked API token." });
          } else if (kind === "sso") {
            await aegisApi.userSSODisable(user.username);
            setUser((prev) => ({ ...prev, sso: null, active_sessions: 0 }));
            setSessions([]);
            toast.add({ type: "success", title: "Disabled SSO login." });
          }
          void reloadUserOnly().catch(() => {});
        }}
      />
    </>
  );
}
