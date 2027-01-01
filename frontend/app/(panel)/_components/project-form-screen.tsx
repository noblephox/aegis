"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  FileDiffIcon,
  PauseIcon,
  PlayIcon,
  SaveIcon,
  ShieldAlertIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";

import {
  DomainDialog,
  type Editing,
} from "@/app/(panel)/_components/domain-dialog";
import { DomainPicker } from "@/app/(panel)/_components/domain-picker";
import {
  PathRulesCard,
  draftRules,
  type DraftRule,
} from "@/app/(panel)/_components/path-rules-card";
import { ProjectEnv } from "@/app/(panel)/_components/project-env";
import {
  ProjectLinks,
  ProjectReach,
} from "@/app/(panel)/_components/project-reach";
import { PROJECT_STATUS } from "@/app/(panel)/_components/project-status";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { SetCrumb } from "@/components/kit/crumbs";
import { FormBar, focusFormBarStatus } from "@/components/kit/form-bar";
import { useFormErrors } from "@/components/kit/form-errors";
import { FormGrid } from "@/components/kit/form-layout";
import { CardStack } from "@/components/kit/layout";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { PageHeader } from "@/components/kit/page-header";
import { SelectField } from "@/components/kit/select-field";
import { Segmented } from "@/components/kit/segmented";
import { StatusBadge } from "@/components/kit/status-badge";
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
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import {
  OLDER_SERVER,
  aegisApi,
  changedMeanwhile,
  type AegisGroup,
  type AegisProject,
  type PathRule,
  type ProjectPatch,
  type ProjectPayload,
  type DomainsResponse,
  type ServersResponse,
} from "@/lib/aegis-api";
import {
  carriedDraft,
  carryDraft,
  dropCarriedDraft,
} from "@/lib/carried-draft";
import { plural } from "@/lib/format";
import { ApiError } from "@/lib/api";
import { aroundChanges, diffLines, diffStats } from "@/lib/line-diff";
import type { OperatorContext } from "@/lib/lockout";
import { lookAgain } from "@/lib/lost-answer";
import { panelRisk, type PanelProject } from "@/lib/panel-project";
import {
  isConflict,
  isUnknownOutcome,
  plainReason,
  plainSaveReason,
  plainThrow,
} from "@/lib/plain-error";
import { listProblem, opensForGroups, ruleProblems } from "@/lib/path-rules";
import { projectProblems, type CheckedField } from "@/lib/project-check";
import { takenNames } from "@/lib/domain-choices";
import { projectState, whyClosed } from "@/lib/project-state";
import { mergeNames, mergeRules, type ListNews } from "@/lib/merge-draft";
import { keepTyped } from "@/lib/typed-since";
import { cn } from "@/lib/utils";

type AuthMode = "public" | "protected";

/** The form's fields, as the user edits them. */
type Draft = {
  name: string;
  domains: string[];
  server: string;
  upstream: string;
  enabled: boolean;
  authMode: AuthMode;
  mtls: boolean;
  sso: boolean;
  token: boolean;
  groups: string[];
  rules: DraftRule[];
  /** Who may open what no rule names; `groups` are its groups. */
  rest: PathRule["access"];
  note: string;
};

const FIELD_LABELS: Record<keyof Draft, string> = {
  name: "Name",
  domains: "Domains",
  server: "Runs on",
  upstream: "Upstream",
  enabled: "Serve on save",
  authMode: "Access",
  mtls: "mTLS",
  sso: "SSO login",
  token: "API token",
  groups: "Allowed groups",
  rules: "Access by path",
  rest: "All other paths",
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
      "Sign in once with a password on the SSO portal; it covers every SSO site.",
  },
  {
    key: "token",
    title: "API token",
    description:
      "For scripts and machines: Authorization: Bearer, Aegis-Token, or Basic with the token as password.",
  },
];

/** `shown`: the rows on screen, which stay the same rows. */
function draftFrom(p?: AegisProject, shown?: DraftRule[]): Draft {
  return {
    name: p?.name ?? "",
    domains: p?.domains ?? [],
    server: p?.server ?? "",
    upstream: p?.upstream ?? "127.0.0.1:",
    enabled: p?.enabled ?? true,
    authMode: p?.auth_mode ?? "protected",
    mtls: p?.mtls_enabled ?? true,
    sso: p?.sso_enabled ?? false,
    token: p?.token_enabled ?? false,
    groups: p?.groups ?? [],
    rules: draftRules(p?.rules ?? [], shown),
    rest: p?.rest_access ?? "groups",
    note: p?.note ?? "",
  };
}

/** Rules as they are sent: their order counts, that of their groups does not. */
const plainRules = (rules: readonly PathRule[]): PathRule[] =>
  rules.map((r) => ({
    path: r.path.trim(),
    access: r.access,
    groups: r.access === "groups" ? [...r.groups].sort() : [],
  }));

function same(key: keyof Draft, one: Draft, other: Draft) {
  if (key === "rules")
    return (
      JSON.stringify(plainRules(one.rules)) ===
      JSON.stringify(plainRules(other.rules))
    );
  const [a, b] = [one[key], other[key]];
  if (Array.isArray(a) && Array.isArray(b)) {
    return [...a].sort().join("\0") === [...b].sort().join("\0");
  }
  if (typeof a === "string" && typeof b === "string") {
    return a.trim() === b.trim();
  }
  return a === b;
}

function payloadFrom(d: Draft): ProjectPayload {
  const protectedMode = d.authMode === "protected";
  return {
    name: d.name.trim(),
    domains: d.domains,
    server: d.server,
    upstream: d.upstream.trim(),
    enabled: d.enabled,
    auth_mode: d.authMode,
    mtls_enabled: protectedMode && d.mtls,
    sso_enabled: protectedMode && d.sso,
    token_enabled: protectedMode && d.token,
    groups: protectedMode && d.rest === "groups" ? d.groups : [],
    groups_match: "any",
    rules: protectedMode ? plainRules(d.rules) : [],
    rest_access: protectedMode ? d.rest : "groups",
    note: d.note.trim(),
  };
}

/** Lists of names in any order; everything else as it stands. */
const sameJson = (a: unknown, b: unknown) => {
  const text = (v: unknown) =>
    JSON.stringify(
      Array.isArray(v) && v.every((x) => typeof x === "string")
        ? [...v].sort()
        : v,
    );
  return text(a) === text(b);
};

/** Only what differs: the rest may have been changed by someone else. */
function patchFrom(saved: Draft, draft: Draft): ProjectPatch {
  const was = payloadFrom(saved);
  return Object.fromEntries(
    Object.entries(payloadFrom(draft)).filter(
      ([key, value]) => !sameJson(value, was[key as keyof ProjectPayload]),
    ),
  );
}

const fieldsThatDiffer = (a: Draft, b: Draft) =>
  (Object.keys(FIELD_LABELS) as (keyof Draft)[]).filter(
    (key) => !same(key, a, b),
  );

/**
 * What was typed since `from`, over what the server has now. Lists are put
 * together: what somebody else added comes in, or a save here would undo it.
 */
function mergeDraft(
  from: Draft,
  now: Draft,
  fresh: Draft,
): { draft: Draft; news: ListNews } {
  const { rules, news } = mergeRules(from.rules, now.rules, fresh.rules);
  return {
    draft: {
      ...keepTyped(from, now, fresh),
      rules,
      groups: mergeNames(from.groups, now.groups, fresh.groups),
      domains: mergeNames(from.domains, now.domains, fresh.domains),
    },
    news,
  };
}
const LISTS: readonly (keyof Draft)[] = ["rules", "groups", "domains"];

/** What somebody else's save brought into the form, in a few words. */
function newsText(from: Draft, now: Draft, fresh: Draft, news: ListNews) {
  const theirs = fieldsThatDiffer(fresh, from).filter((k) => k !== "rules");
  const both = theirs.filter(
    (k) => !LISTS.includes(k) && !same(k, now, from) && !same(k, now, fresh),
  );
  const came = [
    ...news.added.map((p) => `${p} added`),
    ...news.changed.map((p) => `${p} changed`),
    ...news.removed.map((p) => `${p} removed`),
    ...(news.order ? ["the order of the paths"] : []),
    ...theirs.filter((k) => !both.includes(k)).map((k) => FIELD_LABELS[k]),
  ];
  const mine = [...news.both, ...both.map((k) => FIELD_LABELS[k])];
  return [
    came.length > 0 ? `New here: ${came.join(", ")}.` : "",
    mine.length > 0
      ? `Changed by both of you, yours is kept: ${mine.join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** `project` is what `sent` asked for, as far as it says who gets in where. */
const isAsSent = (project: AegisProject, sent: ProjectPatch) =>
  (
    [
      "name",
      "domains",
      "server",
      "upstream",
      "enabled",
      "auth_mode",
      "mtls_enabled",
      "sso_enabled",
      "token_enabled",
      "groups",
      "rest_access",
      "note",
    ] as const
  ).every((key) => {
    const want = sent[key];
    if (want === undefined) return true;
    return sameJson(project[key], want);
  }) &&
  (!sent.rules || sameJson(plainRules(project.rules), sent.rules));

const CHECKED: readonly CheckedField[] = [
  "name",
  "domains",
  "upstream",
  "rules",
];
const NO_PROBLEMS: ReadonlyMap<number, string> = new Map();

const panelView = (p: ProjectPayload): PanelProject => ({
  ...p,
  enabled: p.enabled ?? true,
});

export function ProjectFormScreen({
  serverDomain,
  panelId,
  ssoEnabled,
  availableGroups,
  servers = [],
  names: initialNames = null,
  serverList = null,
  initial,
  operator,
}: {
  serverDomain: string;
  /** The panel's own project; 0 for none. */
  panelId: number;
  ssoEnabled: boolean;
  availableGroups: AegisGroup[];
  /** The other servers, by name. */
  servers?: string[];
  /** The domains here and the names in use. */
  names?: DomainsResponse | null;
  /** The servers' states, as the page was loaded. */
  serverList?: ServersResponse | null;
  initial?: AegisProject;
  /** The signed-in operator, for the self-lockout checks. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial);

  // The last saved project: what the form compares against, and the source
  // of the status actions (they never save unsaved form edits).
  const [saved, setSaved] = useState(initial);
  // A new project starts with the groups that every new one gets.
  const [firstDraft] = useState<Draft>(() => ({
    ...draftFrom(initial),
    ...(initial
      ? {}
      : {
          groups: availableGroups
            .filter((g) => g.default_projects)
            .map((g) => g.name),
        }),
  }));
  const [draft, setDraft] = useState<Draft>(
    () => carriedDraft<Draft>(initial?.id) ?? firstDraft,
  );
  useEffect(dropCarriedDraft, []);
  // As it is now, for a save that comes back later.
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setSaved(initial);
    setDraft(
      mergeDraft(draftFrom(saved), draft, draftFrom(initial, draft.rules))
        .draft,
    );
  }
  const baseline = useMemo(
    () => (saved ? draftFrom(saved) : firstDraft),
    [saved, firstDraft],
  );
  const { formRef, errors, refuse, clear, reset } = useFormErrors(CHECKED);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    clear(key as CheckedField);
    setError(null);
  };

  const enabled = saved?.enabled ?? draft.enabled;
  // From the server's own setting, not from who is signed in: on a public
  // panel nobody is.
  const isPanel = Boolean(initial && initial.id === panelId);

  const edited = useMemo(
    () => fieldsThatDiffer(draft, baseline),
    [draft, baseline],
  );
  const changes = edited.map((key) => FIELD_LABELS[key]);
  const userEdited = edited.length > 0;

  const [names, setNames] = useState(initialNames);
  const [addingDomain, setAddingDomain] = useState<Editing | null>(null);
  const domainNames = names
    ? names.domains.map((d) => d.name)
    : serverDomain
      ? [serverDomain]
      : [];
  const taken = takenNames(names, saved?.name);

  const payload = payloadFrom(draft);
  const payloadKey = JSON.stringify(payload);

  // Nobody gets in: protected with no method or no group.
  const noMethod =
    draft.authMode === "protected" && !draft.mtls && !draft.sso && !draft.token;
  const noGroups =
    draft.authMode === "protected" &&
    draft.rest === "groups" &&
    !opensForGroups(payload);

  const panelNow = isPanel ? panelView(payloadFrom(baseline)) : null;
  const saveRisk =
    panelNow && panelRisk(operator, panelNow, panelView(payload));
  const losses =
    saved?.auth_mode === "protected" && draft.authMode === "public"
      ? lostWhenOpen(saved)
      : "";
  const disableRisk =
    panelNow && panelRisk(operator, panelNow, { ...panelNow, enabled: false });
  // Saved by an older version to ask for all groups. The server keeps that
  // until who gets in is edited; from then on one of them is enough.
  const allGroups = saved?.groups_match === "all";
  const allGroupsEnds =
    allGroups &&
    draft.authMode === "protected" &&
    (["mtls", "sso", "token", "groups", "rest"] as const).some((k) =>
      edited.includes(k),
    );
  const opensToAll =
    isEdit && draft.authMode === "public" && baseline.authMode !== "public";

  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveConfirmOpen, setSaveConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);

  // The Caddyfile preview: the saved project's block against the form's.
  const [preview, setPreview] = useState<{ text: string; key: string } | null>(
    null,
  );
  const previewRef = useRef<HTMLDivElement>(null);
  const previewAsked = useRef(0);
  /** Closes it; an answer that is still on its way opens it no more. */
  const dropPreview = () => {
    previewAsked.current++;
    setPreview(null);
  };
  const previewStale = preview !== null && preview.key !== payloadKey;
  const diff = useMemo(
    () =>
      preview ? diffLines(saved?.caddyfile_preview ?? "", preview.text) : [],
    [preview, saved?.caddyfile_preview],
  );
  const stats = diffStats(diff);
  const shownDiff = isEdit ? aroundChanges(diff) : diff;

  const guard = useLeaveGuard(userEdited);

  /** Marks what is wrong with the form; true when nothing is. */
  function check(): boolean {
    setError(null);
    const problems = projectProblems(payload);
    if (Object.keys(problems).length === 0) {
      reset();
      return true;
    }
    refuse(problems);
    return false;
  }

  /**
   * After a refused save: when someone else saved this project meanwhile,
   * takes over what they changed, except in the fields edited here, and says
   * so. False when that was not the reason.
   */
  async function takeOver(err: unknown): Promise<boolean> {
    if (!saved || !isConflict(err)) return false;
    const fresh = await aegisApi.projectGet(saved.id).catch(() => null);
    if (!fresh || !changedMeanwhile(err, saved.version, fresh.project))
      return false;
    const typed = latest.current;
    const theirs = draftFrom(fresh.project, typed.rules);
    const { draft: merged, news } = mergeDraft(baseline, typed, theirs);
    setSaved(fresh.project);
    setDraft(merged);
    dropPreview();
    setError(
      `Not saved: someone else changed this project meanwhile. ${newsText(baseline, typed, theirs, news)} Check it, then save again`,
    );
    return true;
  }

  async function handlePreview() {
    if (!check()) return;
    const key = payloadKey;
    const asked = ++previewAsked.current;
    try {
      const res = await aegisApi.projectPreview({
        ...payload,
        id: saved?.id,
      });
      if (asked !== previewAsked.current) return;
      setPreview({ text: res.caddyfile_preview, key });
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
      if (asked === previewAsked.current) setError(plainReason(err));
    }
  }

  /** The change, or what the server has of it when its answer was lost. */
  async function update(
    was: AegisProject,
    patch: ProjectPatch,
  ): Promise<{ project: AegisProject; notice?: string }> {
    // It wants every field, and would not see a colleague's change.
    if (was.version === undefined) throw new ApiError(426, OLDER_SERVER);
    try {
      return await aegisApi.projectUpdate(was.id, patch);
    } catch (err) {
      if (isConflict(err) && patch.version !== undefined) {
        // WebKit sends a PUT again by itself when its answer was lost: then
        // this refusal is about our own change.
        const fresh = await aegisApi.projectGet(was.id).catch(() => null);
        if (
          fresh?.project.version === patch.version + 1 &&
          isAsSent(fresh.project, patch)
        )
          return fresh;
      }
      if (!isUnknownOutcome(err)) throw err;
      const { found } = await lookAgain(async () => {
        const { project } = await aegisApi.projectGet(was.id);
        return project.version > was.version && isAsSent(project, patch)
          ? project
          : null;
      });
      if (!found) throw err;
      return { project: found };
    }
  }

  async function create(): Promise<AegisProject> {
    try {
      return (await aegisApi.projectCreate(payload)).project;
    } catch (err) {
      if (!isUnknownOutcome(err)) throw err;
      const name = payload.name.toLowerCase();
      const { found, asked } = await lookAgain(async () => {
        const { managed } = await aegisApi.projectsList();
        return managed.find((p) => p.name.toLowerCase() === name) ?? null;
      });
      if (found && isAsSent(found, payload)) return found;
      if (found)
        throw new ApiError(
          409,
          `${payload.name} is already there, but not as filled in here. Look at it under Projects`,
        );
      if (asked)
        throw new ApiError(
          0,
          "The answer was lost, and the project is not there. Try again",
        );
      throw err;
    }
  }

  async function performSave() {
    if (savingRef.current) return;
    savingRef.current = true;
    setError(null);
    setSaving(true);
    try {
      if (isEdit && saved) {
        const res = await update(saved, {
          ...patchFrom(baseline, draft),
          version: saved.version,
        });
        setSaved(res.project);
        setDraft(
          (now) =>
            mergeDraft(draft, now, draftFrom(res.project, now.rules)).draft,
        );
        dropPreview();
        toast.add({
          type: "success",
          title: `Saved ${res.project.name}`,
          description: [res.notice, soonText(res.project)]
            .filter(Boolean)
            .join(" "),
        });
        router.refresh();
      } else {
        const project = await create();
        const fresh = draftFrom(project);
        const typed = mergeDraft(draft, latest.current, fresh).draft;
        // The new page has no switch for it, only its own Enable button.
        typed.enabled = fresh.enabled;
        if (fieldsThatDiffer(typed, fresh).length > 0)
          carryDraft(project.id, typed);
        toast.add({
          type: "success",
          title: `Created ${project.name}`,
          description: soonText(project),
        });
        guard.done(`/projects/${project.id}`);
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
      if (await takeOver(err)) return;
      const reason = plainSaveReason(err);
      // The daemon names the domain that is taken or unknown.
      if (payload.domains.some((d) => reason.includes(d)))
        refuse({ domains: reason });
      else setError(reason);
    }
  }

  function requestSave() {
    if (savingRef.current || saving || (isEdit && !userEdited)) return;
    if (!check()) return;
    if (saveRisk || opensToAll) setSaveConfirmOpen(true);
    else void save();
  }

  // Its own action: only the status, never the unsaved edits in the form.
  // Enabling opens the site, so it is refused when this page shows an older
  // state of it; disabling always goes through.
  async function setProjectEnabled(next: boolean) {
    if (!saved) return;
    const res = await update(
      saved,
      next ? { enabled: true, version: saved.version } : { enabled: false },
    );
    // Fields not edited here follow what the server has now.
    setSaved(res.project);
    setDraft(
      (now) =>
        mergeDraft(baseline, now, draftFrom(res.project, now.rules)).draft,
    );
    toast.add({
      type: "success",
      title: res.project.enabled
        ? `Enabled ${res.project.name}`
        : `Disabled ${res.project.name}`,
    });
    router.refresh();
  }

  async function enable() {
    try {
      await setProjectEnabled(true);
    } catch (err) {
      if (!(await takeOver(err)))
        toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const invalid = (key: CheckedField) =>
    errors[key]
      ? { "aria-invalid": true, "aria-describedby": `proj-${key}-error` }
      : {};
  const fieldError = (key: CheckedField) =>
    errors[key] ? (
      <FieldError id={`proj-${key}-error`}>{errors[key]}</FieldError>
    ) : null;

  const serverOptions = [
    { value: "here", label: "This server" },
    ...[...new Set([...servers, ...(draft.server ? [draft.server] : [])])].map(
      (name) => ({ value: `s:${name}`, label: name }),
    ),
  ];

  const routingCard = (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Routing</CardTitle>
        <CardDescription>
          Let the app listen on 127.0.0.1 only, so nobody gets around Caddy.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field
          data-name="name"
          data-invalid={Boolean(errors.name) || undefined}
        >
          <FieldLabel htmlFor="proj-name">Name</FieldLabel>
          <Input
            id="proj-name"
            value={draft.name}
            onChange={(e) => set("name", e.target.value)}
            {...invalid("name")}
          />
          {fieldError("name")}
        </Field>
        <Field
          data-name="domains"
          data-invalid={Boolean(errors.domains) || undefined}
        >
          <FieldLabel id="proj-domains-label" htmlFor="proj-domains">
            Domains
          </FieldLabel>
          <DomainPicker
            id="proj-domains"
            labelledBy="proj-domains-label"
            describedBy={errors.domains ? "proj-domains-error" : undefined}
            invalid={Boolean(errors.domains)}
            value={draft.domains}
            onChange={(v) => set("domains", v)}
            onAddDomain={(name) => setAddingDomain({ domain: null, name })}
            domains={domainNames}
            taken={taken}
            project={draft.name}
          />
          {fieldError("domains")}
        </Field>
        {serverOptions.length > 1 ? (
          <Field>
            <FieldLabel id="proj-server-label">Runs on</FieldLabel>
            <SelectField
              id="proj-server"
              labelledBy="proj-server-label"
              value={draft.server ? `s:${draft.server}` : "here"}
              onValueChange={(v) =>
                set("server", v?.startsWith("s:") ? v.slice(2) : "")
              }
              options={serverOptions}
            />
          </Field>
        ) : null}
        <Field
          data-name="upstream"
          data-invalid={Boolean(errors.upstream) || undefined}
        >
          <FieldLabel htmlFor="proj-upstream">Upstream</FieldLabel>
          <Input
            id="proj-upstream"
            value={draft.upstream}
            onChange={(e) => set("upstream", e.target.value)}
            {...invalid("upstream")}
            placeholder="127.0.0.1:3000"
          />
          {fieldError("upstream") ??
            (draft.server ? (
              <FieldDescription>
                The app&apos;s address on {draft.server}.
              </FieldDescription>
            ) : null)}
        </Field>
        <Field>
          <FieldLabel htmlFor="proj-note" optional>
            Note
          </FieldLabel>
          <Input
            id="proj-note"
            value={draft.note}
            onChange={(e) => set("note", e.target.value)}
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

  // Full width under the two: a row has a path, a choice and groups. A public
  // project has nothing to tell apart, so it goes away.
  const pathsCard =
    draft.authMode === "protected" ? (
      <PathRulesCard
        rules={draft.rules}
        onRules={(v) => set("rules", v)}
        rest={draft.rest}
        onRest={(v) => {
          set("rest", v);
          clear("rules");
        }}
        groups={draft.groups}
        onGroups={(v) => set("groups", v)}
        availableGroups={availableGroups}
        isPanel={isPanel}
        problems={errors.rules ? ruleProblems(draft.rules) : NO_PROBLEMS}
        problem={errors.rules ? (listProblem(payload) ?? undefined) : undefined}
        allOfThem={allGroups && !allGroupsEnds}
      />
    ) : null;

  const accessCard = (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Access</CardTitle>
        <CardDescription>
          {draft.authMode === "public"
            ? "Anyone who can reach the domain gets in, without signing in."
            : "A user gets in with any one of the enabled methods."}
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
                  const checked = draft[m.key];
                  const description =
                    m.key === "sso" && !ssoEnabled
                      ? "The browser asks for the username and SSO password. An SSO portal, set up in Settings, shows a sign-in page instead."
                      : m.description;
                  return (
                    <FieldLabel key={m.key} htmlFor={`auth-${m.key}`}>
                      <Field orientation="horizontal">
                        <Checkbox
                          id={`auth-${m.key}`}
                          checked={checked}
                          onCheckedChange={(v) => set(m.key, v === true)}
                        />
                        <FieldContent>
                          <FieldTitle>{m.title}</FieldTitle>
                          <FieldDescription>{description}</FieldDescription>
                        </FieldContent>
                      </Field>
                    </FieldLabel>
                  );
                })}
              </div>
            </Field>

            {allGroupsEnds ? (
              <Alert variant="warn">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>One group is enough from now on</AlertTitle>
                <AlertDescription>
                  Until now this project asked for all of its groups. Once you
                  save this change, users in any one of them get in.
                </AlertDescription>
              </Alert>
            ) : null}

            {(noMethod || noGroups) && !(saved?.enabled && whyClosed(saved)) ? (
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
            <li>
              Caddy still sends the app&apos;s{" "}
              <code className="font-mono text-xs">X-Proxy-Secret</code>, so the
              app can tell a request came through Caddy.
            </li>
          </ul>
        ) : null}

        {isPanel && draft.authMode === "public" && !saveRisk ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>Anyone can manage Aegis</AlertTitle>
            <AlertDescription>
              The panel needs no sign-in: whoever reaches{" "}
              {payload.domains.join(", ") || "it"} can change users, projects
              and certificates.
            </AlertDescription>
          </Alert>
        ) : null}

        {saveRisk ? (
          <Alert variant="destructive">
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>{saveRisk.title}</AlertTitle>
            <AlertDescription>
              <ul className="grid gap-1">
                {saveRisk.reasons.map((r) => (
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
            <StatusBadge
              look={
                PROJECT_STATUS[saved ? projectState(saved, names) : "enabled"]
              }
            />
          ) : undefined
        }
        actions={
          isEdit && saved ? (
            <>
              {enabled && saved.domains.length > 0 ? (
                <>
                  <ProjectLinks domains={saved.domains} />
                  <ActionsDivider />
                </>
              ) : null}
              {saved.env.length > 0 ? (
                <>
                  <ProjectEnv project={saved} />
                  <ActionsDivider />
                </>
              ) : null}
              {enabled ? (
                <Button variant="outline" onClick={() => setDisableOpen(true)}>
                  <PauseIcon aria-hidden />
                  Disable
                </Button>
              ) : (
                <ActionButton
                  variant="outline"
                  icon={<PlayIcon aria-hidden />}
                  onAction={enable}
                >
                  Enable
                </ActionButton>
              )}
              <Button
                variant="outline-danger"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2Icon aria-hidden />
                Delete
              </Button>
            </>
          ) : undefined
        }
      />

      <CardStack>
        {saved ? (
          <ProjectReach
            project={saved}
            names={names}
            onNames={setNames}
            initialServers={serverList}
          />
        ) : null}
        {isPanel ? (
          <Alert variant="info">
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>This is the panel&apos;s own project</AlertTitle>
            <AlertDescription>
              The panel asks before a change that opens it to everyone or may
              lock you out.
            </AlertDescription>
          </Alert>
        ) : null}

        <form
          ref={formRef}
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
            left={routingCard}
            right={accessCard}
          />
          {pathsCard}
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
                          : `Against the saved config: ${plural(stats.added, "line")} added, ${stats.removed} removed.`
                        : "What Caddy gets for this site once you create it."}
                  </CardDescription>
                </div>
                <CopyButton value={preview.text} label="Caddyfile snippet" />
              </CardHeader>
              {isEdit && stats.added + stats.removed === 0 ? null : (
                <CardContent>
                  <CodeBlock
                    size="sm"
                    className={cn(
                      "transition-opacity duration-150",
                      previewStale && "opacity-60",
                    )}
                  >
                    <CodeBlockContent className="px-0 group-data-[size=sm]/code-block:px-0">
                      {shownDiff.map((line, i) =>
                        line === null ? (
                          <div key={i} className="px-2.5 text-muted-foreground">
                            …
                          </div>
                        ) : (
                          <div
                            key={i}
                            className={cn(
                              "flex min-w-fit px-2.5",
                              line.kind === "add" && "bg-ok-bg text-ok-fg",
                              line.kind === "del" &&
                                "bg-danger-bg text-danger-fg",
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
                            <span className="whitespace-pre">
                              {line.text || " "}
                            </span>
                          </div>
                        ),
                      )}
                    </CodeBlockContent>
                  </CodeBlock>
                </CardContent>
              )}
            </Card>
          ) : null}

          <FormBar
            form={{
              isNew: !isEdit,
              changes,
              problems: CHECKED.filter((key) => errors[key]).map((key) => ({
                name: key,
                label: FIELD_LABELS[key],
              })),
              otherErrors: error ? [error] : [],
            }}
          >
            {isEdit ? (
              <Button
                type="button"
                variant="outline"
                disabled={!userEdited || saving}
                onClick={() => {
                  setDraft(draftFrom(saved));
                  setError(null);
                  dropPreview();
                  reset();
                  // The button that was pressed is off now.
                  requestAnimationFrame(() =>
                    focusFormBarStatus(formRef.current),
                  );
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
              Preview
            </ActionButton>
            <ActionButton
              type="submit"
              icon={<SaveIcon aria-hidden />}
              busy={saving}
              disabled={isEdit && !userEdited}
            >
              {isEdit ? "Save" : "Create"}
            </ActionButton>
          </FormBar>
        </form>
      </CardStack>

      <DomainDialog
        editing={addingDomain}
        known={domainNames}
        ips={names?.server_ips ?? []}
        returnFocus="proj-domains"
        onClose={() => setAddingDomain(null)}
        onSaved={(list) => setNames(list)}
      />

      <LeaveGuardDialog
        guard={guard}
        changes={changes}
        description={
          saving
            ? "A save is in progress; leaving now will not cancel it."
            : undefined
        }
      />

      <ConfirmDialog
        open={saveConfirmOpen}
        onOpenChange={setSaveConfirmOpen}
        title={
          saveRisk
            ? `Save ${saved?.name ?? "project"}?`
            : `Open ${saved?.name ?? "project"} to everyone?`
        }
        description={
          saveRisk ? (
            <LockoutNote
              title={saveRisk.title}
              reasons={saveRisk.reasons}
              undo={saveRisk.lockout}
            >
              The change counts right away.{losses}
            </LockoutNote>
          ) : enabled ? (
            `Anyone who can reach it gets in right away, without signing in.${losses}`
          ) : (
            `Anyone who can reach it gets in without signing in, as soon as the project is enabled.${losses}`
          )
        }
        typeToConfirm={saveRisk ? saved?.name : undefined}
        action={saveRisk ? "Save anyway" : "Open to everyone"}
        onConfirm={async () => {
          try {
            await performSave();
          } catch (err) {
            if (!(await takeOver(err))) throw plainThrow(err);
          }
        }}
      />

      {isEdit && saved ? (
        <>
          <ConfirmDialog
            open={disableOpen}
            onOpenChange={setDisableOpen}
            title={`Disable ${saved.name}?`}
            description={
              <LockoutNote reasons={disableRisk?.reasons ?? []}>
                Caddy stops serving {namesOf(saved)} until you enable it again.
                Settings and access rules are kept.
              </LockoutNote>
            }
            typeToConfirm={disableRisk ? saved.name : undefined}
            action="Disable project"
            onConfirm={async () => {
              try {
                await setProjectEnabled(false);
              } catch (err) {
                throw plainThrow(err);
              }
            }}
          />
          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            title={`Delete ${saved.name}?`}
            description={
              <LockoutNote reasons={isPanel ? [PANEL_DELETED] : []}>
                Caddy stops serving {namesOf(saved)} right away. Its access
                rules and its secret are deleted.
              </LockoutNote>
            }
            typeToConfirm={isPanel ? saved.name : undefined}
            action="Delete project"
            onConfirm={async () => {
              try {
                await aegisApi.projectDelete(saved.id);
              } catch (err) {
                throw plainThrow(err);
              }
              toast.add({ type: "success", title: `Deleted ${saved.name}` });
              guard.done("/projects");
            }}
          />
        </>
      ) : null}
    </>
  );
}

/** What goes for good when a project is opened to everyone. */
function lostWhenOpen(p: AegisProject) {
  const rules = p.rules?.length ?? 0;
  const parts = [
    ...(rules > 0 ? [plural(rules, "path rule")] : []),
    ...(p.groups.length > 0 ? ["groups"] : []),
    "sign-in methods",
  ];
  const last = parts.pop();
  return ` Its ${parts.length > 0 ? `${parts.join(", ")} and ` : ""}${last} are deleted.`;
}

const namesOf = (p: AegisProject) =>
  p.domains.length > 3
    ? `${p.name} at its ${p.domains.length} domains`
    : p.domains.join(", ") || p.name;

/** What to say about domains whose DNS records are new. */
const soonText = (p: AegisProject) =>
  p.new_domains?.length
    ? `${p.new_domains.join(", ")} works within a minute: the DNS record is new.`
    : undefined;

const PANEL_DELETED =
  "The panel project is deleted, so Caddy stops serving this panel.";

/** Between what opens the project, what sets it up and what changes it. */
function ActionsDivider() {
  return (
    <Separator
      orientation="vertical"
      // On a phone the buttons wrap, and a line would begin or end a row.
      className="mx-1 bg-input max-md:hidden data-vertical:h-4 data-vertical:self-center"
    />
  );
}
