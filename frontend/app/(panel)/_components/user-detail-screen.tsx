"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  GlobeIcon,
  KeyRoundIcon,
  LayersIcon,
  LockIcon,
  LogOutIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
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
import {
  isNotFound,
  plainReason,
  plainSaveReason,
  plainThrow,
} from "@/lib/plain-error";
import { ActionButton } from "@/components/kit/action-button";
import { useNow } from "@/components/kit/ashy-context";
import {
  CappedList,
  ShowAllButton,
  useCapped,
} from "@/components/kit/capped-list";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { SetCrumb } from "@/components/kit/crumbs";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { DialogError } from "@/components/kit/form-errors";
import { CardGrid, CardStack } from "@/components/kit/layout";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { LinkButton } from "@/components/kit/link-button";
import { MultiSelect } from "@/components/kit/multi-select";
import { PageHeader } from "@/components/kit/page-header";
import {
  StatusBadge,
  defineStatuses,
  type StatusLook,
} from "@/components/kit/status-badge";
import { Time } from "@/components/kit/time";
import { ItemList } from "@/components/widgets/item-list";
import { Button } from "@/components/ui/button";
import {
  CARD_BLEED,
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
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
import { plural } from "@/lib/format";
import { userLockout, type OperatorContext } from "@/lib/lockout";
import {
  changedProfile,
  profileNews,
  rebaseProfile,
  type Profile,
} from "@/lib/profile-draft";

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
        <Card>
          <CardHeader>
            <CardTitle as="h2">Profile</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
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
                onChange={(groups) =>
                  setView((prev) => ({
                    ...prev,
                    draft: { ...prev.draft, groups },
                  }))
                }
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
                onChange={(e) => {
                  const note = e.target.value;
                  setView((prev) => ({
                    ...prev,
                    draft: { ...prev.draft, note },
                  }));
                }}
              />
            </Field>
          </CardContent>
          <CardFooter className="flex-col items-start gap-3">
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

        {/* All three in one row, or one under another: never two and one. What
          grows (projects, sessions) is a card below. */}
        <CardGrid
          cols={3}
          className="grid-cols-1 @min-[56rem]/page:grid-cols-3"
        >
          <CredentialCard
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
            note={
              oldCA
                ? "Of the old Root CA: it works until the rotation is finished. Rotate it to get a new one."
                : undefined
            }
            action={user.mtls ? "Rotate cert" : "Issue cert"}
            onAction={() => setCredential("mtls")}
            remove={user.mtls ? "Revoke" : null}
            unset={
              user.mtls
                ? null
                : "Signs in a browser or a device without a password."
            }
            onRemove={() => ask("mtls")}
          >
            <Definition label="Serial" mono className={FIRST}>
              {user.mtls?.serial.slice(0, 16)}
            </Definition>
            <Expires iso={user.mtls?.not_after} now={now} empty="—" />
            <Definition label="Last used">
              <Time iso={user.mtls?.last_used_at} mode="ago" empty="Never" />
            </Definition>
          </CredentialCard>

          <CredentialCard
            kind="token"
            icon={KeyRoundIcon}
            title="API token"
            look={credentialLook(
              user,
              Boolean(user.token),
              user.token?.expires_at,
              now,
            )}
            action={user.token ? "Rotate token" : "Issue token"}
            onAction={() => setCredential("token")}
            remove={user.token ? "Revoke" : null}
            unset={user.token ? null : "Lets scripts and machines in."}
            onRemove={() => ask("token")}
          >
            <Definition label="Prefix" mono className={FIRST}>
              {`${user.token?.prefix}_••••`}
            </Definition>
            <Expires iso={user.token?.expires_at} now={now} empty="Never" />
            <Definition label="Last used">
              <Time iso={user.token?.last_used_at} mode="ago" empty="Never" />
            </Definition>
          </CredentialCard>

          <CredentialCard
            kind="sso"
            icon={LockIcon}
            title="SSO login"
            look={credentialLook(user, Boolean(user.sso), null, now)}
            action={user.sso ? "Change password" : "Set password"}
            onAction={() => setCredential("sso")}
            remove={user.sso ? "Remove" : null}
            unset={user.sso ? null : "Signs in with a password."}
            onRemove={() => ask("sso")}
          >
            <Definition label="Active sessions" className={FIRST}>
              <span className="tabular-nums">{sessions.length}</span>
            </Definition>
            <Definition label="Password set">
              <Time iso={user.sso?.updated_at} mode="ago" />
            </Definition>
            <Definition label="Last login">
              <Time iso={user.sso?.last_auth_at} mode="ago" empty="Never" />
            </Definition>
          </CredentialCard>
        </CardGrid>

        <CanOpen user={user} projects={projects} />

        {sessions.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle as="h2">Active SSO sessions</CardTitle>
              <CardAction>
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

const NEEDS: StatusLook = { tone: "warn", label: "Not yet" };

/** Which protected projects this user can open, and what keeps them out. */
function CanOpen({
  user,
  projects,
}: {
  user: AegisUser;
  projects: AegisProject[];
}) {
  const now = useNow();
  const access = accessOf(user, projects, now);
  const capped = useCapped(access, 10);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Can open</CardTitle>
      </CardHeader>
      <CardContent>
        <ItemList
          label="Projects"
          items={
            user.enabled
              ? capped.shown.map(({ project: p, needs }) => ({
                  key: String(p.id),
                  icon: GlobeIcon,
                  title: p.name,
                  detail: needs ?? p.domains.join(", "),
                  value: needs ? <StatusBadge look={NEEDS} /> : undefined,
                  href: `/projects/${p.id}`,
                }))
              : []
          }
          empty={
            <p className="text-sm text-muted-foreground">
              {!user.enabled
                ? "Only public projects while the account is disabled."
                : user.groups.length === 0
                  ? "Only public projects: no groups yet."
                  : "Only public projects: no protected one allows these groups."}
            </p>
          }
        />
        {user.enabled ? (
          <ShowAllButton capped={capped} noun="projects" className="mt-3" />
        ) : null}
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

/** The first fact has its own line where three do not fit beside each other. */
const FIRST = "@max-[28rem]:col-span-full";
const THREE = "[&>dl]:@min-[28rem]:grid-cols-3!";

function Expires({
  iso,
  now,
  empty,
}: {
  iso: string | null | undefined;
  now: string | null;
  empty: string;
}) {
  return (
    <Definition
      label={expiryState(iso, now) === "expired" ? "Expired" : "Expires"}
    >
      <Time iso={iso} mode="day" empty={empty} />
    </Definition>
  );
}

function CredentialCard({
  kind,
  icon: Icon,
  title,
  look,
  action,
  onAction,
  remove,
  onRemove,
  note,
  unset,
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
  note?: string;
  /** What it is for, while the user has none. */
  unset: string | null;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2">
          <Icon className="size-4 shrink-0" aria-hidden />
          {title}
        </CardTitle>
        <CardAction>
          <StatusBadge look={look} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex-1">
        {unset ? (
          <p className="text-sm text-muted-foreground">{unset}</p>
        ) : (
          // The kit pairs values up on a narrow page: three of them left one alone.
          <DefinitionList columns={2} className={THREE}>
            {children}
          </DefinitionList>
        )}
        {note ? (
          <p className="mt-3 text-sm text-muted-foreground">{note}</p>
        ) : null}
      </CardContent>
      <CardFooter className="mt-auto gap-2">
        <Button id={issueId(kind)} variant="outline" onClick={onAction}>
          {remove ? <RotateCwIcon aria-hidden /> : <PlusIcon aria-hidden />}
          {action}
        </Button>
        {remove ? (
          <Button variant="outline-danger" onClick={onRemove}>
            {remove}
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}
