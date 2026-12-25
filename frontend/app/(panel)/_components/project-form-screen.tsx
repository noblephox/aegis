"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  EyeIcon,
  FileDiffIcon,
  LayersIcon,
  PauseIcon,
  PlayIcon,
  SaveIcon,
  ShieldAlertIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";

import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { SetCrumb } from "@/components/kit/crumbs";
import { FormBar } from "@/components/kit/form-bar";
import { FormGrid } from "@/components/kit/form-layout";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { MultiSelect } from "@/components/kit/multi-select";
import { PageHeader } from "@/components/kit/page-header";
import { Segmented } from "@/components/kit/segmented";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  type AegisGroup,
  type AegisProject,
  type ProjectPayload,
} from "@/lib/aegis-api";
import { describeError } from "@/lib/api";
import { diffLines, diffStats } from "@/lib/line-diff";
import {
  deletePanelLockout,
  isPanelProject,
  projectLockout,
  type OperatorContext,
} from "@/lib/lockout";
import { cn } from "@/lib/utils";

const STATUS = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

type AuthMode = "public" | "protected";

/** The form's fields, as the user edits them. */
type Draft = {
  name: string;
  domain: string;
  upstream: string;
  enabled: boolean;
  authMode: AuthMode;
  mtls: boolean;
  sso: boolean;
  token: boolean;
  groups: string[];
  publicPaths: string;
  note: string;
};

const FIELD_LABELS: Record<keyof Draft, string> = {
  name: "Name",
  domain: "Domain",
  upstream: "Upstream",
  enabled: "Serve on save",
  authMode: "Access",
  mtls: "mTLS",
  sso: "SSO login",
  token: "API token",
  groups: "Allowed groups",
  publicPaths: "Public paths",
  note: "Note",
};

const METHODS: {
  key: "mtls" | "sso" | "token";
  title: string;
  description: string;
}[] = [
  {
    key: "mtls",
    title: "mTLS client certificate",
    description:
      "The browser or client presents a certificate this server issued.",
  },
  {
    key: "sso",
    title: "SSO login",
    description:
      "Sign in once with a password on the login portal; a cookie covers every SSO site.",
  },
  {
    key: "token",
    title: "API token",
    description:
      "For scripts and machines: Authorization: Bearer, Aegis-Token, or Basic with the token as password.",
  },
];

function draftFrom(p?: AegisProject): Draft {
  return {
    name: p?.name ?? "",
    domain: p?.domain ?? "",
    upstream: p?.upstream ?? "127.0.0.1:",
    enabled: p?.enabled ?? true,
    authMode: p?.auth_mode ?? "protected",
    mtls: p?.mtls_enabled ?? true,
    sso: p?.sso_enabled ?? false,
    token: p?.token_enabled ?? false,
    groups: p?.groups ?? [],
    publicPaths: (p?.public_paths ?? []).join("\n"),
    note: p?.note ?? "",
  };
}

function parseList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function sameValue(a: Draft[keyof Draft], b: Draft[keyof Draft]) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return [...a].sort().join("\0") === [...b].sort().join("\0");
  }
  if (typeof a === "string" && typeof b === "string") {
    return a.trim() === b.trim();
  }
  return a === b;
}

/**
 * Every project's groups are matched with ANY: one shared group lets a user
 * in. Older projects saved with "match ALL" switch to ANY on their next save.
 */
function payloadFrom(
  d: Draft,
  enabled: boolean,
  ssoEnabled: boolean,
): ProjectPayload {
  const protectedMode = d.authMode === "protected";
  return {
    name: d.name.trim(),
    domain: d.domain.trim(),
    upstream: d.upstream.trim(),
    enabled,
    auth_mode: d.authMode,
    mtls_enabled: protectedMode && d.mtls,
    sso_enabled: protectedMode && ssoEnabled && d.sso,
    token_enabled: protectedMode && d.token,
    groups: protectedMode ? d.groups : [],
    groups_match: "any",
    public_paths: protectedMode ? parseList(d.publicPaths) : [],
    note: d.note.trim(),
  };
}

export function ProjectFormScreen({
  serverDomain,
  ssoEnabled,
  availableGroups,
  initial,
  operator,
}: {
  serverDomain: string;
  ssoEnabled: boolean;
  availableGroups: AegisGroup[];
  initial?: AegisProject;
  /** The signed-in operator, for the self-lockout checks. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial);

  // The last saved project: what the form compares against, and the source
  // of the status actions (they never save unsaved form edits).
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(initial));
  const [env, setEnv] = useState<string[]>(initial?.env ?? []);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    const prevBase = draftFrom(saved);
    const hasEdits = (Object.keys(FIELD_LABELS) as (keyof Draft)[])
      .filter((key) => !(isEdit && key === "enabled"))
      .some((key) => !sameValue(draft[key], prevBase[key]));
    setPrevInitial(initial);
    setSaved(initial);
    setEnv(initial?.env ?? []);
    if (!hasEdits) {
      setDraft(draftFrom(initial));
    }
  }
  const baseline = useMemo(() => draftFrom(saved), [saved]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const enabled = saved?.enabled ?? draft.enabled;
  const isPanel = isPanelProject(operator, saved?.domain);
  const legacyAllMatch = saved?.groups_match === "all";

  // Fields explicitly changed by the operator in the form (drives leave guard
  // and Discard so opening a legacy/migrated project doesn't block navigation).
  const userChanges = useMemo(
    () =>
      (Object.keys(FIELD_LABELS) as (keyof Draft)[])
        .filter((key) => !(isEdit && key === "enabled"))
        .filter((key) => !sameValue(draft[key], baseline[key]))
        .map((key) => FIELD_LABELS[key]),
    [draft, baseline, isEdit],
  );
  // All changes that saving will apply, including implicit migrations.
  const changes = useMemo(() => {
    const labels = [...userChanges];
    if (
      saved?.sso_enabled &&
      !ssoEnabled &&
      draft.authMode === "protected" &&
      !labels.includes(FIELD_LABELS.sso)
    ) {
      labels.push(FIELD_LABELS.sso);
    }
    if (legacyAllMatch) labels.push("Group match");
    return labels;
  }, [
    userChanges,
    draft.authMode,
    legacyAllMatch,
    saved?.sso_enabled,
    ssoEnabled,
  ]);
  const userEdited = userChanges.length > 0;
  const canSave = changes.length > 0;

  const payload = payloadFrom(
    draft,
    isEdit ? enabled : draft.enabled,
    ssoEnabled,
  );
  const payloadKey = JSON.stringify(payload);

  // Nobody gets in: protected with no method or no group.
  const noMethod =
    draft.authMode === "protected" &&
    !draft.mtls &&
    !(ssoEnabled && draft.sso) &&
    !draft.token;
  const noGroups = draft.authMode === "protected" && draft.groups.length === 0;

  // Saving this form as the panel's own project would lock the operator out.
  const saveLockout = isPanel
    ? projectLockout(operator, {
        domain: payload.domain,
        enabled: payload.enabled ?? true,
        auth_mode: payload.auth_mode,
        mtls_enabled: payload.mtls_enabled,
        sso_enabled: payload.sso_enabled,
        token_enabled: payload.token_enabled,
        groups: payload.groups,
      })
    : [];
  const disableLockout =
    isPanel && saved
      ? projectLockout(operator, {
          ...saved,
          enabled: false,
        })
      : [];
  const deleteLockout = isPanel ? deletePanelLockout(operator) : [];

  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveConfirmOpen, setSaveConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [error, setError] = useState<{ message: string; key: string } | null>(
    null,
  );
  const visibleError = error && error.key === payloadKey ? error.message : null;

  // The Caddyfile preview: the saved project's block against the form's.
  const [preview, setPreview] = useState<{ text: string; key: string } | null>(
    null,
  );
  const previewRef = useRef<HTMLDivElement>(null);
  const previewStale = preview !== null && preview.key !== payloadKey;
  const diff = useMemo(
    () =>
      preview ? diffLines(saved?.caddyfile_preview ?? "", preview.text) : [],
    [preview, saved?.caddyfile_preview],
  );
  const stats = diffStats(diff);

  const guard = useLeaveGuard(userEdited);

  function fail(err: unknown, fallback: string) {
    const message =
      err instanceof Error && err.message ? err.message : fallback;
    // API messages are lowercase ("domain must be ..."); show them as a sentence.
    setError({
      message: message.charAt(0).toUpperCase() + message.slice(1),
      key: payloadKey,
    });
  }

  async function handlePreview() {
    setError(null);
    const key = payloadKey;
    try {
      const res = await aegisApi.projectPreview(payload);
      setPreview({ text: res.caddyfile_preview, key });
      if (!isEdit && res.env) setEnv(res.env);
      requestAnimationFrame(() => {
        const reduce = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        previewRef.current?.scrollIntoView({
          behavior: reduce ? "auto" : "smooth",
          block: "nearest",
        });
      });
    } catch (err) {
      fail(err, "Validation failed.");
    }
  }

  async function performSave() {
    if (savingRef.current) return;
    savingRef.current = true;
    setError(null);
    setSaving(true);
    try {
      if (isEdit && saved) {
        const res = await aegisApi.projectUpdate(saved.id, payload);
        setSaved(res.project);
        setDraft(draftFrom(res.project));
        setEnv(res.project.env ?? []);
        setPreview(null);
        toast.add({
          type: "success",
          title: `Saved ${res.project.domain} and reloaded Caddy.`,
        });
        router.refresh();
      } else {
        const res = await aegisApi.projectCreate(payload);
        toast.add({
          type: "success",
          title: `Created ${res.project.domain} and reloaded Caddy.`,
        });
        guard.done(`/projects/${res.project.id}`);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function save() {
    try {
      await performSave();
    } catch (err) {
      fail(err, "Could not save project.");
    }
  }

  function requestSave() {
    if (savingRef.current || saving || (isEdit && !canSave)) return;
    if (saveLockout.length > 0) setSaveConfirmOpen(true);
    else void save();
  }

  // Enabling or disabling is its own action: it saves only the status, from
  // the last saved project, never the unsaved edits in the form.
  async function setProjectEnabled(next: boolean) {
    if (!saved) return;
    const res = await aegisApi.projectUpdate(saved.id, {
      ...payloadFrom(draftFrom(saved), next, ssoEnabled),
      groups_match: "any",
    });
    setSaved(res.project);
    setEnv(res.project.env ?? []);
    toast.add({
      type: "success",
      title: res.project.enabled
        ? `Enabled ${res.project.domain}`
        : `Disabled ${res.project.domain}`,
    });
    router.refresh();
  }

  async function revealEnv() {
    if (!saved) return;
    try {
      const res = await aegisApi.projectGet(saved.id, true);
      setEnv(res.project.env ?? []);
    } catch (err) {
      toast.add({ type: "error", title: describeError(err) });
    }
  }

  const routingCard = (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Routing</CardTitle>
        <CardDescription>
          Every enrolled service should bind strictly to 127.0.0.1 so traffic
          cannot bypass Caddy.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field>
          <FieldLabel htmlFor="proj-name">Name</FieldLabel>
          <Input
            id="proj-name"
            value={draft.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder="Grafana"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="proj-domain">Domain</FieldLabel>
          <Input
            id="proj-domain"
            value={draft.domain}
            onChange={(e) => set("domain", e.target.value)}
            placeholder={
              serverDomain ? `app.${serverDomain}` : "app.example.com"
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="proj-upstream">Upstream</FieldLabel>
          <Input
            id="proj-upstream"
            value={draft.upstream}
            onChange={(e) => set("upstream", e.target.value)}
            placeholder="127.0.0.1:3000"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="proj-note">Note</FieldLabel>
          <Input
            id="proj-note"
            value={draft.note}
            onChange={(e) => set("note", e.target.value)}
            placeholder="Optional description"
          />
        </Field>
        {!isEdit ? (
          <Field orientation="horizontal">
            <Switch
              id="proj-enabled"
              checked={draft.enabled}
              onCheckedChange={(v) => set("enabled", v)}
            />
            <FieldContent>
              <FieldLabel htmlFor="proj-enabled">Serve on save</FieldLabel>
              <FieldDescription>
                Off saves the project but keeps it out of Caddy until you enable
                it.
              </FieldDescription>
            </FieldContent>
          </Field>
        ) : null}
      </CardContent>
    </Card>
  );

  // Its own card under Routing, so the two columns stay about as tall as
  // each other; a public project has no paths to except, so it goes away.
  const pathsCard =
    draft.authMode === "protected" ? (
      <Card>
        <CardHeader>
          <CardTitle as="h2">Public paths</CardTitle>
          <CardDescription>
            Optional. Paths anyone may reach without signing in, one per line,
            like a webhook or a health check. Identity headers are still
            stripped.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Textarea
            id="proj-pub-paths"
            aria-label="Public paths"
            rows={3}
            value={draft.publicPaths}
            onChange={(e) => set("publicPaths", e.target.value)}
            placeholder={"/webhook/*\n/healthz"}
          />
        </CardContent>
      </Card>
    ) : null;

  const accessCard = (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Access</CardTitle>
        <CardDescription>
          {draft.authMode === "public"
            ? "Anyone who can reach the domain gets in, without signing in."
            : "A user gets in with any one of the enabled methods, if they're in at least one allowed group."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field>
          <FieldLabel id="proj-access-label">Who can reach it</FieldLabel>
          <Segmented<AuthMode>
            labelledBy="proj-access-label"
            label="Who can reach it"
            value={draft.authMode}
            onChange={(v) => set("authMode", v)}
            options={[
              { value: "protected", label: "Signed-in users" },
              { value: "public", label: "Everyone (public)" },
            ]}
          />
        </Field>

        {draft.authMode === "protected" ? (
          <>
            <Field>
              <FieldLabel id="proj-methods-label">Sign-in methods</FieldLabel>
              <div
                role="group"
                aria-labelledby="proj-methods-label"
                className="grid gap-2"
              >
                {METHODS.map((m) => {
                  const unavailable = m.key === "sso" && !ssoEnabled;
                  const checked = draft[m.key] && !unavailable;
                  return (
                    <label
                      key={m.key}
                      htmlFor={`auth-${m.key}`}
                      className={cn(
                        "flex h-full cursor-pointer items-start gap-3 rounded-lg border border-border p-3 transition-colors duration-150",
                        checked && "border-primary-edge bg-selected",
                        unavailable && "cursor-not-allowed opacity-70",
                      )}
                    >
                      <Checkbox
                        id={`auth-${m.key}`}
                        className="mt-0.5"
                        checked={checked}
                        disabled={unavailable}
                        onCheckedChange={(v) => set(m.key, v === true)}
                      />
                      <span className="grid gap-0.5">
                        <span className="text-sm font-medium">{m.title}</span>
                        <span className="text-xs text-muted-foreground">
                          {unavailable
                            ? "Set up the SSO portal in Settings first."
                            : m.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </Field>

            <Field>
              <FieldLabel id="proj-groups-label" htmlFor="proj-groups">
                Allowed groups
              </FieldLabel>
              <MultiSelect
                id="proj-groups"
                labelledBy="proj-groups-label"
                icon={<LayersIcon aria-hidden />}
                noun="groups"
                placeholder="Select groups…"
                options={groupOptions(availableGroups)}
                value={draft.groups}
                onChange={(v) => set("groups", v)}
                disabled={availableGroups.length === 0}
              />
              <FieldDescription>
                {availableGroups.length === 0
                  ? "No groups yet: create one under Groups first."
                  : "A user in any one of these groups gets in."}
                {legacyAllMatch
                  ? " This project was saved to require all of its groups; saving switches it to any one."
                  : null}
              </FieldDescription>
            </Field>

            {noMethod || noGroups ? (
              <Alert variant="warn">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>Nobody can reach this site</AlertTitle>
                <AlertDescription>
                  {noMethod && noGroups
                    ? "Turn on a sign-in method and allow at least one group."
                    : noMethod
                      ? "Turn on at least one sign-in method."
                      : "Allow at least one group."}
                </AlertDescription>
              </Alert>
            ) : null}
          </>
        ) : null}

        {!isPanel && draft.authMode === "public" ? (
          <ul className="grid gap-2 rounded-lg border border-border p-3 text-sm text-muted-foreground">
            <li>Visitors don&apos;t sign in, and no groups apply.</li>
            <li>
              The app gets no user headers: any a visitor sends are stripped.
            </li>
            <li>
              Caddy still sends the app&apos;s{" "}
              <code className="font-mono text-xs">X-Proxy-Secret</code>, so the
              app can tell a request came through Caddy.
            </li>
          </ul>
        ) : null}

        {isPanel && draft.authMode === "public" ? (
          <Alert variant="warn">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>Anyone could manage Aegis</AlertTitle>
            <AlertDescription>
              A public panel needs no sign-in: whoever reaches{" "}
              {draft.domain || "its domain"} can change users, projects and
              certificates.
            </AlertDescription>
          </Alert>
        ) : null}

        {saveLockout.length > 0 ? (
          <Alert variant="destructive">
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>Saving this locks you out of the panel</AlertTitle>
            <AlertDescription>
              <ul className="grid gap-1">
                {saveLockout.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );

  return (
    <>
      {isEdit && saved ? (
        <SetCrumb segment={String(saved.id)} label={saved.name} />
      ) : null}
      <PageHeader
        title={isEdit && saved ? saved.name : "New project"}
        back={{ href: "/projects", label: "Projects" }}
        meta={
          isEdit ? (
            <StatusBadge look={enabled ? STATUS.enabled : STATUS.disabled} />
          ) : undefined
        }
        actions={
          isEdit && saved ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline-danger"
                onClick={() => setDeleteOpen(true)}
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
                    setProjectEnabled(true).catch((err: unknown) =>
                      toast.add({ type: "error", title: describeError(err) }),
                    )
                  }
                >
                  Enable
                </ActionButton>
              )}
            </div>
          ) : undefined
        }
      />

      {isPanel ? (
        <Alert variant="info">
          <ShieldAlertIcon aria-hidden />
          <AlertTitle>This is the panel&apos;s own project</AlertTitle>
          <AlertDescription>
            You&apos;re using it right now. The panel asks before any change
            that would lock you out.
          </AlertDescription>
        </Alert>
      ) : null}

      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          requestSave();
        }}
        noValidate
        className="grid min-w-0 grid-cols-1 gap-(--card-gap)"
      >
        {/* Both columns as tall as the taller one: the last card of each
            stretches, so switching to public leaves no hole beside Routing. */}
        <FormGrid
          className="[&_[data-slot=form-grid]]:items-stretch [&_[data-slot=form-grid]>div]:flex [&_[data-slot=form-grid]>div]:flex-col [&_[data-slot=form-grid]>div>:last-child]:flex-1"
          left={
            <>
              {routingCard}
              {pathsCard}
            </>
          }
          right={accessCard}
        />

        {preview ? (
          <Card ref={previewRef} className="scroll-mt-4">
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div className="grid gap-1">
                <CardTitle as="h2">
                  {isEdit ? "Caddyfile changes" : "Generated Caddyfile"}
                </CardTitle>
                <CardDescription>
                  {previewStale
                    ? "Out of date: the form changed. Preview again to refresh."
                    : isEdit
                      ? stats.added + stats.removed === 0
                        ? "Saving doesn't change this site's Caddy config."
                        : `Against the saved config: ${stats.added} line(s) added, ${stats.removed} removed.`
                      : "What Caddy gets for this site once you create it."}
                </CardDescription>
              </div>
              <CopyButton value={preview.text} label="Caddyfile snippet" />
            </CardHeader>
            <CardContent>
              <CodeBlock
                size="sm"
                className={cn(
                  "transition-opacity duration-150",
                  previewStale && "opacity-60",
                )}
              >
                <CodeBlockContent className="px-0 group-data-[size=sm]/code-block:px-0">
                  {diff.map((line, i) => (
                    <div
                      key={i}
                      className={cn(
                        "flex min-w-fit px-2.5",
                        line.kind === "add" && "bg-ok-bg text-ok-fg",
                        line.kind === "del" && "bg-danger-bg text-danger-fg",
                      )}
                    >
                      <span
                        aria-hidden
                        className="w-4 shrink-0 text-muted-foreground select-none"
                      >
                        {line.kind === "add"
                          ? "+"
                          : line.kind === "del"
                            ? "−"
                            : " "}
                      </span>
                      <span className="sr-only">
                        {line.kind === "add"
                          ? "Added: "
                          : line.kind === "del"
                            ? "Removed: "
                            : ""}
                      </span>
                      <span className="whitespace-pre">{line.text || " "}</span>
                    </div>
                  ))}
                </CodeBlockContent>
              </CodeBlock>
            </CardContent>
          </Card>
        ) : null}

        {env.length > 0 ? (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle as="h2">App environment</CardTitle>
                <CardDescription>
                  Put these lines in the app&apos;s .env. Caddy sends the secret
                  with every request, so the app can check it before trusting
                  the user headers. AUTH_MODE is only read by Ashy apps.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                {saved ? (
                  <ActionButton
                    variant="outline"
                    icon={<EyeIcon aria-hidden />}
                    onAction={revealEnv}
                  >
                    Reveal secret
                  </ActionButton>
                ) : null}
                <CopyButton value={env.join("\n")} label="App environment" />
              </div>
            </CardHeader>
            <CardContent>
              <CodeBlock size="sm">
                <CodeBlockContent>{env.join("\n")}</CodeBlockContent>
              </CodeBlock>
            </CardContent>
          </Card>
        ) : null}

        <FormBar
          form={{
            isNew: !isEdit,
            changes,
            problems: [],
            otherErrors: visibleError ? [visibleError] : [],
          }}
        >
          {isEdit ? (
            <Button
              type="button"
              variant="outline"
              disabled={!userEdited || saving}
              onClick={() => {
                setDraft(draftFrom(saved));
                setEnv(saved?.env ?? []);
                setError(null);
              }}
            >
              <Undo2Icon aria-hidden />
              Discard
            </Button>
          ) : null}
          <ActionButton
            type="button"
            variant="outline"
            icon={<FileDiffIcon aria-hidden />}
            onAction={handlePreview}
          >
            {isEdit ? "Preview changes" : "Preview Caddyfile"}
          </ActionButton>
          <ActionButton
            type="submit"
            icon={<SaveIcon aria-hidden />}
            busy={saving}
            disabled={isEdit && !canSave}
          >
            {isEdit ? "Save & reload Caddy" : "Create & reload Caddy"}
          </ActionButton>
        </FormBar>
      </form>

      <LeaveGuardDialog
        guard={guard}
        changes={userChanges}
        description={
          saving
            ? "A save is in progress; leaving now will not cancel it."
            : undefined
        }
      />

      <ConfirmDialog
        open={saveConfirmOpen}
        onOpenChange={setSaveConfirmOpen}
        title={`Save ${saved?.name ?? "project"}?`}
        description={
          <LockoutNote reasons={saveLockout}>
            Caddy reloads with the new access rules right away.
          </LockoutNote>
        }
        typeToConfirm={saved?.name}
        action="Save anyway"
        onConfirm={async () => {
          await performSave();
        }}
      />

      {isEdit && saved ? (
        <>
          <ConfirmDialog
            open={disableOpen}
            onOpenChange={setDisableOpen}
            title={`Disable ${saved.name}?`}
            description={
              <LockoutNote reasons={disableLockout}>
                Caddy stops serving {saved.domain} until you enable it again.
                Settings and access rules are kept.
              </LockoutNote>
            }
            typeToConfirm={disableLockout.length ? saved.name : undefined}
            action="Disable project"
            onConfirm={async () => {
              await setProjectEnabled(false);
            }}
          />
          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            destructive
            title={`Delete ${saved.name}?`}
            description={
              <LockoutNote reasons={deleteLockout}>
                Removes {saved.domain} from Aegis and reloads Caddy immediately.
              </LockoutNote>
            }
            typeToConfirm={deleteLockout.length ? saved.name : undefined}
            action="Delete project"
            onConfirm={async () => {
              await aegisApi.projectDelete(saved.id);
              toast.add({
                type: "success",
                title: `Removed ${saved.domain}`,
              });
              guard.done("/projects");
            }}
          />
        </>
      ) : null}
    </>
  );
}

function groupOptions(groups: AegisGroup[]) {
  return groups.map((g) => ({ value: g.name, label: g.name }));
}
