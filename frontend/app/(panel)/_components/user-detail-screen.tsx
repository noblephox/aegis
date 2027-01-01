"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  HistoryIcon,
  GlobeIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  LogOutIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  SaveIcon,
  ShieldCheckIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";

import {
  CertificateDialog,
  PasswordDialog,
  TokenDialog,
  type CredentialKind,
} from "@/app/(panel)/_components/credential-dialogs";
import { firstOf, focusIfLost } from "@/app/(panel)/_components/focus-if-lost";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { usePaged } from "@/app/(panel)/_components/use-paged";
import {
  isNotFound,
  plainReason,
  plainSaveReason,
  plainThrow,
} from "@/lib/plain-error";
import { ActionButton } from "@/components/kit/action-button";
import { useNow } from "@/components/kit/ashy-context";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { SetCrumb } from "@/components/kit/crumbs";
import { DialogError } from "@/components/kit/form-errors";
import { CardStack, SplitRow } from "@/components/kit/layout";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { LinkButton } from "@/components/kit/link-button";
import { MultiSelect } from "@/components/kit/multi-select";
import { NameStack } from "@/components/kit/name-stack";
import { PageHeader } from "@/components/kit/page-header";
import { SearchInput } from "@/components/kit/search-input";
import {
  StatusBadge,
  defineStatuses,
  type StatusLook,
} from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
import { ItemList } from "@/components/widgets/item-list";
import { Button } from "@/components/ui/button";
import {
  CARD_BLEED,
  CARD_INSET,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  changedMeanwhile,
  type AegisGroup,
  type AegisProject,
  type AegisUser,
  type CAKey,
  type SSOSession,
} from "@/lib/aegis-api";
import { accessOf } from "@/lib/access";
import { browserLabel } from "@/lib/browser-label";
import { onOldCA } from "@/lib/ca-rotation";
import { credentialLabel, expiryState, expiryTone } from "@/lib/expiry";
import { num, plural } from "@/lib/format";
import { userLockout, type OperatorContext } from "@/lib/lockout";
import {
  changedProfile,
  profileNews,
  rebaseProfile,
  type Profile,
} from "@/lib/profile-draft";
import { partsText } from "@/lib/path-rules";
import { cn } from "@/lib/utils";

const ACCOUNT = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

const OLD_CA: StatusLook = { tone: "info", label: "Old CA" };
const CRED_OFF: StatusLook = { tone: "neutral", label: "Not set" };

/** Active, 4 days left, Expired; grey while the account is disabled. */
function credentialLook(
  user: AegisUser,
  has: boolean,
  expires: string | null | undefined,
  now: string | null,
): StatusLook {
  if (!has) return CRED_OFF;
  const state = expiryState(expires, now);
  if (!user.enabled && state !== "expired") return ACCOUNT.disabled;
  return {
    tone: user.enabled ? expiryTone(state) : "neutral",
    label: credentialLabel(expires, now),
  };
}

const TOGGLE_ID = "account-toggle";
const issueId = (kind: CredentialKind) => `issue-${kind}`;

/** The server's answer, and what was typed over it. */
type View = { user: AegisUser; sessions: SSOSession[]; draft: Profile };

const viewOf = (user: AegisUser, sessions: SSOSession[]): View => ({
  user,
  sessions,
  draft: { groups: user.groups, note: user.note },
});

type ConfirmKind = "user" | "disable" | "sessions" | CredentialKind;

export function UserDetailScreen({
  initialUser,
  initialSessions,
  availableGroups,
  projects,
  caKeys,
  operator,
}: {
  initialUser: AegisUser;
  initialSessions: SSOSession[];
  availableGroups: AegisGroup[];
  projects: AegisProject[];
  /** Two of them while the Root CA is being rotated. */
  caKeys: CAKey[];
  /** The signed-in operator, for the self-lockout checks. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const now = useNow();
  const [view, setView] = useState(() => viewOf(initialUser, initialSessions));
  const { user, sessions, draft } = view;

  /** Takes the server's answer; what was typed stays. */
  function adopt(fresh: AegisUser, freshSessions?: SSOSession[]) {
    setView((prev) => ({
      user: fresh,
      sessions: freshSessions ?? prev.sessions,
      draft: rebaseProfile(prev.user, prev.draft, fresh),
    }));
  }

  const [seen, setSeen] = useState({ initialUser, initialSessions });
  if (
    seen.initialUser !== initialUser ||
    seen.initialSessions !== initialSessions
  ) {
    setSeen({ initialUser, initialSessions });
    adopt(initialUser, initialSessions);
  }

  const groupOptions = useMemo(
    () => availableGroups.map((g) => ({ value: g.name, label: g.name })),
    [availableGroups],
  );

  const mine = changedProfile(user, draft);
  const changes = [
    ...(mine.groups ? ["Groups"] : []),
    ...(mine.note !== undefined ? ["Note"] : []),
  ];
  const oldCA = onOldCA(user, caKeys);
  const hasMethod = Boolean(user.mtls || user.sso || user.token);
  const guard = useLeaveGuard(changes.length > 0);
  const [profileLockout, setProfileLockout] = useState<string[] | null>(null);
  const [profileError, setProfileError] = useState<{
    text: string;
    news: string[];
  } | null>(null);

  const [credential, setCredential] = useState<CredentialKind | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  /** The question that is up, or was last: where the focus goes after it. */
  const asked = useRef<ConfirmKind | null>(null);
  const ask = (kind: ConfirmKind) => {
    asked.current = kind;
    setConfirm(kind);
  };

  /** Looks again, after a success or a failure: the page shows what is true. */
  async function reload(): Promise<AegisUser | null> {
    try {
      const data = await aegisApi.userGet(user.username);
      adopt(data.user, data.sessions);
      return data.user;
    } catch (err) {
      // Deleted meanwhile: the page itself says so.
      if (isNotFound(err)) router.refresh();
      return null;
    }
  }

  async function saveProfile(confirmed = false) {
    if (changes.length === 0) return;
    const lockout = mine.groups
      ? userLockout(operator, user.username, {
          kind: "groups",
          groups: mine.groups,
        })
      : [];
    if (!confirmed && lockout.length > 0) {
      setProfileLockout(lockout);
      return;
    }
    setProfileError(null);
    try {
      const res = await aegisApi.userUpdate(user.username, {
        ...mine,
        version: user.version,
      });
      adopt(res.user);
      toast.add({ type: "success", title: `Saved ${res.user.username}` });
    } catch (err) {
      const before = user;
      const fresh = await reload();
      setProfileError(
        changedMeanwhile(err, before.version, fresh)
          ? {
              text: "Somebody else changed this user meanwhile. What you typed is still here. Save again to keep yours.",
              news: profileNews(before, fresh ?? before),
            }
          : { text: plainSaveReason(err), news: [] },
      );
      if (confirmed) throw plainThrow(err);
    }
  }

  async function setEnabled(enabled: boolean) {
    const res = await aegisApi.userUpdate(user.username, { enabled });
    adopt(res.user, enabled ? undefined : []);
    toast.add({
      type: "success",
      title: `${enabled ? "Enabled" : "Disabled"} ${res.user.username}`,
    });
  }

  async function signOutAll() {
    const res = await aegisApi.userSessionsRevoke(user.username);
    setView((prev) => ({
      ...prev,
      user: { ...prev.user, active_sessions: 0 },
      sessions: [],
    }));
    if (ownSession) {
      // This page has lost its session too: on to the sign-in page.
      window.location.reload();
      return;
    }
    toast.add({
      type: "success",
      title: `Signed out ${plural(res.revoked, "session")}`,
    });
  }

  /** Runs from a plain button: a failure is a toast, and the page looks again. */
  async function attempt(run: () => Promise<void>, title: string) {
    try {
      await run();
    } catch (err) {
      toast.add({ type: "error", title, description: plainReason(err) });
      await reload();
    }
  }

  async function runConfirmed(kind: ConfirmKind) {
    const name = user.username;
    try {
      switch (kind) {
        case "user":
          await aegisApi.userDelete(name);
          toast.add({ type: "success", title: `Deleted ${name}` });
          guard.done("/users");
          return;
        case "disable":
          return await setEnabled(false);
        case "sessions":
          return await signOutAll();
        case "mtls":
          await aegisApi.userMTLSRevoke(name);
          setView((prev) => ({ ...prev, user: { ...prev.user, mtls: null } }));
          toast.add({ type: "success", title: "Revoked the certificate" });
          break;
        case "token":
          await aegisApi.userTokenRevoke(name);
          setView((prev) => ({ ...prev, user: { ...prev.user, token: null } }));
          toast.add({ type: "success", title: "Revoked the API token" });
          break;
        case "sso":
          await aegisApi.userSSODisable(name);
          setView((prev) => ({
            ...prev,
            user: { ...prev.user, sso: null, active_sessions: 0 },
            sessions: [],
          }));
          toast.add({ type: "success", title: "Removed the SSO password" });
          break;
      }
      void reload();
    } catch (err) {
      await reload();
      throw plainThrow(err);
    }
  }

  // Signing out everywhere ends this session too, but the password still works.
  const ownSession =
    operator?.username === user.username && operator.method === "sso";

  const confirmLockout =
    confirm === null || confirm === "sessions"
      ? []
      : userLockout(
          operator,
          user.username,
          confirm === "user"
            ? { kind: "delete" }
            : confirm === "disable"
              ? { kind: "disable" }
              : { kind: "revoke", method: confirm },
        );
  const question = confirm ? QUESTIONS[confirm] : null;

  const dialogProps = {
    user,
    operator,
    onOpenChange: (open: boolean) => {
      if (!open) setCredential(null);
    },
    onFailed: () => void reload(),
  };

  return (
    <>
      <SetCrumb segment={user.username} label={user.username} />
      <PageHeader
        title={user.username}
        mono
        back={{ href: "/users", label: "Users" }}
        meta={
          <StatusBadge
            look={user.enabled ? ACCOUNT.enabled : ACCOUNT.disabled}
          />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <LinkButton
              href={`/audit?of=${encodeURIComponent(`user:${user.username}`)}`}
            >
              <HistoryIcon aria-hidden />
              History
            </LinkButton>
            <Button variant="outline-danger" onClick={() => ask("user")}>
              <Trash2Icon aria-hidden />
              Delete
            </Button>
            {user.enabled ? (
              <Button
                id={TOGGLE_ID}
                variant="outline"
                onClick={() => ask("disable")}
              >
                <PauseIcon aria-hidden />
                Disable
              </Button>
            ) : (
              <ActionButton
                id={TOGGLE_ID}
                variant="outline"
                icon={<PlayIcon aria-hidden />}
                onAction={async () => {
                  await attempt(
                    () => setEnabled(true),
                    `Could not enable ${user.username}`,
                  );
                  focusIfLost(TOGGLE_ID);
                }}
              >
                Enable
              </ActionButton>
            )}
          </div>
        }
      />

      <CardStack>
        <SplitRow ratio="2:3">
          <Card>
            <CardHeader>
              <CardTitle as="h2">Profile</CardTitle>
            </CardHeader>
            <CardContent className="grid flex-1 content-start gap-4">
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
                  value={[...draft.groups]}
                  onChange={(groups) => {
                    setProfileError(null);
                    setView((prev) => ({
                      ...prev,
                      draft: { ...prev.draft, groups },
                    }));
                  }}
                  disabled={groupOptions.length === 0}
                />
                <FieldDescription>
                  {groupOptions.length === 0
                    ? "There are no groups yet. Create one under Groups first."
                    : null}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="u-note" optional>
                  Note
                </FieldLabel>
                <Input
                  id="u-note"
                  maxLength={500}
                  value={draft.note}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (changes.length > 0) void saveProfile();
                  }}
                  onChange={(e) => {
                    const note = e.target.value;
                    setProfileError(null);
                    setView((prev) => ({
                      ...prev,
                      draft: { ...prev.draft, note },
                    }));
                  }}
                />
              </Field>
            </CardContent>
            <CardFooter className="mt-auto flex-col items-end gap-3">
              {/* Beside the button that was pressed: on a phone the top of the
                card is out of sight. */}
              {profileError ? (
                <DialogError className="w-full">
                  {[profileError.text, ...profileError.news].map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </DialogError>
              ) : null}
              <ActionButton
                icon={<SaveIcon aria-hidden />}
                disabled={changes.length === 0}
                onAction={() => saveProfile()}
              >
                Save profile
              </ActionButton>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle as="h2">Sign-in methods</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              <ul
                className={cn(
                  "grid flex-1 auto-rows-fr divide-y border-t sm:grid-cols-[auto_minmax(0,1fr)_auto]",
                  CARD_BLEED,
                )}
              >
                <Method
                  kind="mtls"
                  icon={ShieldCheckIcon}
                  title="mTLS certificate"
                  look={
                    oldCA &&
                    user.enabled &&
                    expiryState(user.mtls?.not_after, now) === "ok"
                      ? OLD_CA
                      : credentialLook(
                          user,
                          Boolean(user.mtls),
                          user.mtls?.not_after,
                          now,
                        )
                  }
                  action={user.mtls ? "Rotate" : "Issue"}
                  onAction={() => setCredential("mtls")}
                  remove={user.mtls ? "Revoke" : null}
                  onRemove={() => ask("mtls")}
                  paired={hasMethod}
                >
                  {!user.mtls ? (
                    "Signs in a browser or a device without a password"
                  ) : oldCA ? (
                    "Of the old Root CA: it works until the rotation is finished"
                  ) : (
                    <>
                      <Expires iso={user.mtls.not_after} now={now} /> ·{" "}
                      <Used iso={user.mtls.last_used_at} />
                    </>
                  )}
                </Method>
                <Method
                  kind="sso"
                  icon={LockIcon}
                  title="SSO password"
                  look={credentialLook(user, Boolean(user.sso), null, now)}
                  action={user.sso ? "Change" : "Set"}
                  onAction={() => setCredential("sso")}
                  remove={user.sso ? "Remove" : null}
                  onRemove={() => ask("sso")}
                  paired={hasMethod}
                >
                  {user.sso ? (
                    <>
                      Set <Time iso={user.sso.updated_at} mode="ago" /> ·{" "}
                      {user.sso.last_auth_at ? (
                        <>
                          last login{" "}
                          <Time iso={user.sso.last_auth_at} mode="ago" />
                        </>
                      ) : (
                        "never used"
                      )}
                    </>
                  ) : (
                    "One password for every SSO site"
                  )}
                </Method>
                <Method
                  kind="token"
                  icon={KeyRoundIcon}
                  title="API token"
                  look={credentialLook(
                    user,
                    Boolean(user.token),
                    user.token?.expires_at,
                    now,
                  )}
                  action={user.token ? "Rotate" : "Issue"}
                  onAction={() => setCredential("token")}
                  remove={user.token ? "Revoke" : null}
                  onRemove={() => ask("token")}
                  paired={hasMethod}
                >
                  {user.token ? (
                    <>
                      <Expires iso={user.token.expires_at} now={now} /> ·{" "}
                      <Used iso={user.token.last_used_at} /> ·{" "}
                      <span className="font-mono" translate="no">
                        {user.token.prefix}_…
                      </span>
                    </>
                  ) : (
                    "Lets scripts and machines in"
                  )}
                </Method>
              </ul>
            </CardContent>
          </Card>
        </SplitRow>

        {sessions.length > 0 ? (
          <Sessions
            sessions={sessions}
            action={
              <ActionButton
                variant="outline"
                icon={<LogOutIcon aria-hidden />}
                onAction={async () => {
                  if (ownSession) return ask("sessions");
                  await attempt(
                    signOutAll,
                    `Could not sign out ${user.username}`,
                  );
                  focusIfLost(issueId("sso"));
                }}
              >
                Sign out all
              </ActionButton>
            }
          />
        ) : null}

        <CanOpen user={user} projects={projects} />
      </CardStack>

      <CertificateDialog
        {...dialogProps}
        open={credential === "mtls"}
        onIssued={(fresh) => adopt(fresh)}
      />
      <TokenDialog
        {...dialogProps}
        open={credential === "token"}
        onIssued={(fresh) => adopt(fresh)}
      />
      <PasswordDialog
        {...dialogProps}
        open={credential === "sso"}
        onIssued={(fresh) => adopt(fresh, [])}
      />

      <LeaveGuardDialog guard={guard} changes={changes} />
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
        onConfirm={() => saveProfile(true)}
      />
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={question?.title(user.username) ?? ""}
        description={
          <LockoutNote reasons={confirmLockout}>{question?.text}</LockoutNote>
        }
        typeToConfirm={confirmLockout.length ? user.username : undefined}
        action={question?.action ?? ""}
        returnFocus={() => {
          const kind = asked.current;
          if (kind === null || kind === "user" || kind === "disable")
            return firstOf(TOGGLE_ID);
          return firstOf(issueId(kind === "sessions" ? "sso" : kind));
        }}
        onConfirm={async () => {
          if (confirm) await runConfirmed(confirm);
        }}
      />
    </>
  );
}

const NEEDS: StatusLook = { tone: "neutral", label: "Not yet" };

const PAGE = 10;

function Sessions({
  sessions,
  action,
}: {
  sessions: SSOSession[];
  action: React.ReactNode;
}) {
  const { shown, pager } = usePaged(sessions, PAGE, "Pages of sessions");
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">
          SSO sessions <Total of={sessions.length} />
        </CardTitle>
        <CardAction>{action}</CardAction>
      </CardHeader>
      <CardContent>
        <ItemList
          label="SSO sessions"
          columns={1}
          items={shown.map((s) => ({
            key: String(s.id),
            icon: MonitorIcon,
            title: browserLabel(s.user_agent),
            detail: (
              <>
                <span className="font-mono" translate="no">
                  {s.ip || "—"}
                </span>{" "}
                · seen <Time iso={s.last_seen_at} mode="ago" /> · expires{" "}
                <Time iso={s.expires_at} mode="day" />
              </>
            ),
          }))}
        />
        {pager}
      </CardContent>
    </Card>
  );
}

/** "28", or "3 of 28" while only some of them count. */
const Total = ({ of, now = of }: { of: number; now?: number }) => (
  <span className="font-normal text-muted-foreground tabular-nums">
    {now < of ? `${num(now)} of ` : ""}
    {num(of)}
  </span>
);

/** Which protected projects this user can open, and what keeps them out. */
function CanOpen({
  user,
  projects,
}: {
  user: AegisUser;
  projects: AegisProject[];
}) {
  const now = useNow();
  const [query, setQuery] = useState("");
  const access = user.enabled ? accessOf(user, projects, now) : [];
  const q = query.trim().toLowerCase();
  const found = access.filter(
    ({ project: p, via }) =>
      !q ||
      [p.name, ...p.domains, ...via].some((x) => x.toLowerCase().includes(q)),
  );
  const { shown, pager, first } = usePaged(found, PAGE, "Pages of projects");
  const opens = found.filter((a) => a.needs === null).length;
  // Said once, not in every row.
  const noWayIn = !user.mtls && !user.sso && !user.token;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">
          Can open{" "}
          {access.length > 0 ? <Total of={found.length} now={opens} /> : null}
        </CardTitle>
        {access.length > 0 && noWayIn ? (
          <CardDescription>No sign-in method yet</CardDescription>
        ) : null}
        {/* One page needs no search. */}
        {access.length > PAGE ? (
          <CardAction>
            <SearchInput
              aria-label="Search projects"
              placeholder="Search projects"
              slashShortcut={false}
              debounceMs={0}
              value={query}
              onChange={(next) => {
                setQuery(next);
                first();
              }}
              className="w-56 max-sm:w-40"
            />
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <ItemList
          label="Projects"
          columns={1}
          items={shown.map(({ project: p, needs, parts, via }) => ({
            key: String(p.id),
            icon: GlobeIcon,
            title: p.name,
            detail: [
              noWayIn ? "" : needs,
              partsText(parts),
              needs && !noWayIn ? "" : p.domains.join(", "),
            ]
              .filter(Boolean)
              .join(" · "),
            badge: needs && !noWayIn ? <StatusBadge look={NEEDS} /> : undefined,
            value:
              needs && !noWayIn ? undefined : (
                <span
                  className="flex items-center gap-1"
                  title={via.join(", ")}
                >
                  {via.slice(0, 2).map((group) => (
                    <Tag key={group} mono>
                      {group}
                    </Tag>
                  ))}
                  {via.length > 2 ? <Tag>{`+${via.length - 2}`}</Tag> : null}
                </span>
              ),
            href: `/projects/${p.id}`,
          }))}
          empty={
            <p className="text-sm text-muted-foreground">
              {q
                ? "No project matches."
                : !user.enabled
                  ? "Only public projects while the account is disabled."
                  : user.groups.length === 0
                    ? "Only public projects: no groups yet."
                    : "Only public projects: no protected one allows these groups."}
            </p>
          }
        />
        {pager}
      </CardContent>
    </Card>
  );
}

const QUESTIONS: Record<
  ConfirmKind,
  { title: (name: string) => string; text: string; action: string }
> = {
  user: {
    title: (name) => `Delete ${name}?`,
    text: "Every certificate, token, password and session of this user stops working at once.",
    action: "Delete user",
  },
  disable: {
    title: (name) => `Disable ${name}?`,
    text: "Every credential stops working and active SSO sessions are signed out. Groups and credentials are kept, so enabling the account restores access.",
    action: "Disable account",
  },
  sessions: {
    title: (name) => `Sign out ${name} everywhere?`,
    text: "This is your own account, so this browser is signed out too. Sign in again with your password.",
    action: "Sign out all",
  },
  mtls: {
    title: (name) => `Revoke mTLS certificate for ${name}?`,
    text: "The certificate stops working at once.",
    action: "Revoke",
  },
  token: {
    title: (name) => `Revoke API token for ${name}?`,
    text: "The token stops working at once.",
    action: "Revoke",
  },
  sso: {
    title: (name) => `Remove the SSO password of ${name}?`,
    text: "It stops working at once, and every browser session is signed out.",
    action: "Remove password",
  },
};

function Expires({
  iso,
  now,
}: {
  iso: string | null | undefined;
  now: string | null;
}) {
  if (!iso) return "Never expires";
  return (
    <>
      {expiryState(iso, now) === "expired" ? "Expired" : "Expires"}{" "}
      <Time iso={iso} mode="day" />
    </>
  );
}

function Used({ iso }: { iso: string | null | undefined }) {
  return iso ? (
    <>
      used <Time iso={iso} mode="ago" />
    </>
  ) : (
    "never used"
  );
}

/** One way to sign in: what it is, its state, and what to do with it. */
function Method({
  kind,
  icon: Icon,
  title,
  look,
  action,
  onAction,
  remove,
  onRemove,
  paired,
  children,
}: {
  kind: CredentialKind;
  icon: LucideIcon;
  title: string;
  look: StatusLook;
  action: string;
  onAction: () => void;
  remove: string | null;
  onRemove: () => void;
  /** Some row has two buttons: they keep one width in all of them. */
  paired: boolean;
  /** When it ends and was used, or what it is for. */
  children: React.ReactNode;
}) {
  return (
    <li
      className={cn(
        // The buttons stand in a column of their own.
        "flex flex-wrap items-center gap-x-3 gap-y-2 py-3 sm:col-span-full sm:grid sm:grid-cols-subgrid",
        CARD_INSET,
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {/* The state is the method's, so it stands by its name. */}
      <NameStack
        className="flex-1 max-sm:min-w-40"
        note={children}
        trailing={<StatusBadge look={look} />}
      >
        {title}
      </NameStack>
      <div
        className={cn(
          "flex gap-2 max-sm:w-full sm:grid",
          paired && "sm:grid-cols-2",
        )}
      >
        <Button
          id={issueId(kind)}
          variant="outline"
          aria-label={`${action} ${title}`}
          onClick={onAction}
        >
          {action}
        </Button>
        {remove ? (
          <Button
            variant="outline-danger"
            aria-label={`${remove} ${title}`}
            onClick={onRemove}
          >
            {remove}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
