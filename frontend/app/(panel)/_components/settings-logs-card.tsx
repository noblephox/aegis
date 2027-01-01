"use client";

import { useEffect, useState } from "react";
import { FileTextIcon, SaveIcon, Trash2Icon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  type LogPolicy,
  type LogPolicyResponse,
} from "@/lib/aegis-api";
import { bytes, num, plural } from "@/lib/format";
import { plainSaveReason, plainThrow } from "@/lib/plain-error";
import { typedSince } from "@/lib/typed-since";

type NumberKey = Exclude<keyof LogPolicy, "caddy_access_logs">;

const FIELDS: {
  key: NumberKey;
  label: string;
  note: string;
  min: number;
  max: number;
}[] = [
  {
    key: "audit_ttl_days",
    label: "Keep audit log (days)",
    note: "0 = keep forever. Default 90.",
    min: 0,
    max: 3650,
  },
  {
    key: "audit_max_mb",
    label: "Audit log max size (MB)",
    note: "Oldest entries go first. Default 50.",
    min: 1,
    max: 10240,
  },
  {
    key: "log_ttl_days",
    label: "Keep log files (days)",
    note: "Aegis and Caddy logs. Default 30.",
    min: 1,
    max: 3650,
  },
  {
    key: "log_max_size_mb",
    label: "Max size per file (MB)",
    note: "Then a new file starts. Default 25.",
    min: 1,
    max: 1024,
  },
  {
    key: "log_max_total_mb",
    label: "Max total size (MB)",
    note: "For Aegis and for Caddy, oldest files go first. Default 200.",
    min: 1,
    max: 51200,
  },
];

/** What is deleted as soon as shorter limits are saved. */
function losses(was: LogPolicy, textOf: (key: NumberKey) => string) {
  const less = (key: NumberKey) => {
    const next = Number(textOf(key));
    return next !== was[key] && next > 0 && (was[key] === 0 || next < was[key]);
  };
  return [
    ...(less("audit_ttl_days")
      ? [
          `Audit entries older than ${plural(Number(textOf("audit_ttl_days")), "day")} are deleted.`,
        ]
      : []),
    ...(less("audit_max_mb")
      ? [
          `The oldest audit entries past ${textOf("audit_max_mb")} MB are deleted.`,
        ]
      : []),
    ...(less("log_ttl_days") || less("log_max_total_mb")
      ? ["Older log files go too."]
      : []),
  ];
}

export function SettingsLogsCard({
  initial,
  onEdits,
}: {
  initial: LogPolicyResponse;
  onEdits: (labels: string[]) => void;
}) {
  const [logs, setLogs] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setLogs(initial);
  }
  // Only what was typed; every other field follows the server.
  const [typed, setTyped] = useState<Partial<Record<NumberKey, string>>>({});
  const [access, setAccess] = useState<boolean | null>(null);
  const [errors, setErrors] = useState<Partial<Record<NumberKey, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const policy = logs.policy;
  const accessLogs = access ?? policy.caddy_access_logs;
  const textOf = (key: NumberKey) => typed[key] ?? String(policy[key]);
  const edited = FIELDS.filter(
    (f) => textOf(f.key).trim() !== String(policy[f.key]),
  );
  const labels = edited.map((f) => f.label);
  if (accessLogs !== policy.caddy_access_logs) labels.push("Caddy access logs");
  const labelsKey = labels.join();
  useEffect(() => {
    onEdits(labels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelsKey]);

  async function save(confirmed = false) {
    if (labels.length === 0) return;
    const found: typeof errors = {};
    for (const { key, min, max } of FIELDS) {
      const text = textOf(key).trim();
      if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max)
        found[key] = `A number from ${min} to ${num(max)}`;
    }
    if (
      !found.log_max_total_mb &&
      !found.log_max_size_mb &&
      Number(textOf("log_max_total_mb")) < Number(textOf("log_max_size_mb"))
    )
      found.log_max_total_mb = "Must not be smaller than one file";
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (!confirmed && losses(policy, textOf).length > 0) {
      setAsking(true);
      return;
    }
    const patch: Partial<LogPolicy> = Object.fromEntries(
      edited.map((f) => [f.key, Number(textOf(f.key))]),
    );
    if (accessLogs !== policy.caddy_access_logs)
      patch.caddy_access_logs = accessLogs;
    const sent = Object.fromEntries(
      FIELDS.map((f) => [f.key, textOf(f.key)]),
    ) as Record<NumberKey, string>;
    try {
      const res = await aegisApi.logsPolicyUpdate(patch);
      setLogs(res);
      setTyped((now) => typedSince(now, sent));
      setAccess((now) => (now === accessLogs ? null : now));
      setFailure(null);
      toast.add({
        type: "success",
        title: "Saved the log settings",
        description: res.audit_deleted
          ? `Deleted ${plural(res.audit_deleted, "audit entry", "audit entries")}`
          : undefined,
      });
    } catch (err) {
      setFailure(plainSaveReason(err));
      if (confirmed) throw plainThrow(err);
    }
  }

  const [pruning, setPruning] = useState(false);
  async function prune() {
    try {
      const res = await aegisApi.logsPrune();
      setLogs(res);
      toast.add({
        type: "success",
        title: `Deleted ${plural(res.audit_deleted ?? 0, "audit entry", "audit entries")} and ${plural(res.files_removed ?? 0, "log file")}`,
      });
    } catch (err) {
      throw plainThrow(err);
    }
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle as="h2" className="flex items-center gap-2">
            <FileTextIcon className="size-4" aria-hidden />
            Logs
          </CardTitle>
          <CardDescription>
            Audit log: {plural(logs.audit_stats.count, "entry", "entries")} (
            {bytes(logs.audit_stats.bytes)}) · Aegis:{" "}
            {plural(logs.daemon_logs.files, "file")} (
            {bytes(logs.daemon_logs.bytes)}) · Caddy:{" "}
            {plural(logs.caddy_logs.files, "file")} (
            {bytes(logs.caddy_logs.bytes)}) · in{" "}
            <span className="font-mono [overflow-wrap:anywhere]">
              {logs.log_dir || "/var/log/aegis"}
            </span>
          </CardDescription>
        </div>
        <div>
          <Button variant="outline" onClick={() => setPruning(true)}>
            <Trash2Icon aria-hidden />
            Delete old logs now
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex-1">
        <form
          method="dialog"
          noValidate
          className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {FIELDS.map((f) => {
            const id = `log-${f.key}`;
            const error = errors[f.key];
            return (
              <Field key={f.key} data-invalid={error ? true : undefined}>
                <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
                <Input
                  id={id}
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={`${id}-note`}
                  value={textOf(f.key)}
                  onChange={(e) => {
                    setTyped((t) => ({ ...t, [f.key]: e.target.value }));
                    setErrors((x) => ({
                      ...x,
                      [f.key]: undefined,
                      // It is about both sizes.
                      ...(f.key === "log_max_size_mb"
                        ? { log_max_total_mb: undefined }
                        : {}),
                    }));
                    setFailure(null);
                  }}
                />
                {error ? (
                  <FieldError id={`${id}-note`}>{error}</FieldError>
                ) : (
                  <FieldDescription id={`${id}-note`}>
                    {f.note}
                  </FieldDescription>
                )}
              </Field>
            );
          })}
          <Field>
            <FieldLabel htmlFor="log-caddy-access">
              Caddy access logs
            </FieldLabel>
            {/* As tall as the inputs beside it, so the switch sits on
                their row and the description lines up with theirs. */}
            <div className="flex h-8 items-center gap-2.5">
              <Switch
                id="log-caddy-access"
                checked={accessLogs}
                onCheckedChange={setAccess}
              />
              <label
                htmlFor="log-caddy-access"
                className="cursor-pointer text-sm select-none"
              >
                {accessLogs ? "On" : "Off"}
              </label>
            </div>
            <FieldDescription>Every request to every site.</FieldDescription>
          </Field>
          {failure ? (
            <FieldError className="md:col-span-3">{failure}</FieldError>
          ) : null}
          {/* Enter sends a form with several fields only when it has a submit button. */}
          <button type="submit" hidden />
        </form>
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <ActionButton
          icon={<SaveIcon aria-hidden />}
          onAction={() => save()}
          disabled={labels.length === 0}
        >
          Save
        </ActionButton>
      </CardFooter>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Delete old entries now?"
        description={`${losses(policy, textOf).join(" ")} This can't be undone.`}
        action="Save and delete"
        onConfirm={() => save(true)}
      />
      <ConfirmDialog
        open={pruning}
        onOpenChange={setPruning}
        title="Delete old logs now?"
        description="Aegis deletes what is past the saved limits by itself, a little later. This does it now, and it can't be undone."
        action="Delete old logs"
        onConfirm={prune}
      />
    </Card>
  );
}
