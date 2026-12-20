"use client";

import { useState } from "react";
import {
  DownloadIcon,
  FileTextIcon,
  GlobeLockIcon,
  HardDriveDownloadIcon,
  Trash2Icon,
} from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { PageHeader } from "@/components/kit/page-header";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  type LogPolicyResponse,
  type SSOConfig,
} from "@/lib/aegis-api";
import { num } from "@/lib/format";

const SSO_STATE = defineStatuses({
  enabled: { tone: "ok", label: "Enabled" },
  disabled: { tone: "neutral", label: "Disabled" },
});

function formatBytes(b: number): string {
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

export function SettingsScreen({
  domain,
  initialSSO,
  initialLogs,
}: {
  domain: string;
  initialSSO: SSOConfig;
  initialLogs: LogPolicyResponse;
}) {
  const [sso, setSSO] = useState<SSOConfig>(initialSSO);
  const [ssoHost, setSSOHost] = useState(
    initialSSO.host || (domain ? `auth.${domain}` : ""),
  );
  const [ttlHours, setTtlHours] = useState(
    String(
      Math.max(1, Math.round((initialSSO.session_ttl_sec || 604800) / 3600)),
    ),
  );
  const [portalPort, setPortalPort] = useState(
    String(initialSSO.portal_port || 3200),
  );
  const [portalEnv, setPortalEnv] = useState<string[]>([]);
  const [disableOpen, setDisableOpen] = useState(false);

  const [logs, setLogs] = useState<LogPolicyResponse>(initialLogs);
  const [auditTTLDays, setAuditTTLDays] = useState(
    String(initialLogs.policy.audit_ttl_days),
  );
  const [auditMaxMB, setAuditMaxMB] = useState(
    String(initialLogs.policy.audit_max_mb),
  );
  const [logTTLDays, setLogTTLDays] = useState(
    String(initialLogs.policy.log_ttl_days),
  );
  const [logMaxSizeMB, setLogMaxSizeMB] = useState(
    String(initialLogs.policy.log_max_size_mb),
  );
  const [logMaxTotalMB, setLogMaxTotalMB] = useState(
    String(initialLogs.policy.log_max_total_mb),
  );
  const [caddyAccessLogs, setCaddyAccessLogs] = useState(
    initialLogs.policy.caddy_access_logs,
  );

  const [backupPass, setBackupPass] = useState("");
  const [backupConfirm, setBackupConfirm] = useState("");

  async function saveSSO() {
    const hours = Number.parseInt(ttlHours, 10) || 168;
    const port = Number.parseInt(portalPort, 10) || 3200;
    const updated = await aegisApi.ssoEnable(
      ssoHost.trim(),
      hours * 3600,
      port,
    );
    setSSO(updated);
    setPortalEnv(updated.env);
    toast.add({
      type: "success",
      title: `SSO portal active at https://${updated.host}`,
    });
  }

  async function saveLogPolicy() {
    const res = await aegisApi.logsPolicyUpdate({
      audit_ttl_days: Number.parseInt(auditTTLDays, 10) || 0,
      audit_max_mb: Number.parseInt(auditMaxMB, 10) || 50,
      log_ttl_days: Number.parseInt(logTTLDays, 10) || 30,
      log_max_size_mb: Number.parseInt(logMaxSizeMB, 10) || 25,
      log_max_total_mb: Number.parseInt(logMaxTotalMB, 10) || 200,
      caddy_access_logs: caddyAccessLogs,
    });
    setLogs(res);
    toast.add({
      type: "success",
      title: "Saved log retention policy and reloaded Caddy.",
    });
  }

  async function pruneLogsNow() {
    const res = await aegisApi.logsPrune();
    setLogs(res);
    toast.add({
      type: "success",
      title: `Pruned ${res.audit_deleted ?? 0} audit row(s) and ${res.files_removed ?? 0} rotated file(s).`,
    });
  }

  async function downloadBackup() {
    if (backupPass.length < 8) {
      toast.add({
        type: "error",
        title: "Backup passphrase must be at least 8 characters.",
      });
      return;
    }
    if (backupPass !== backupConfirm) {
      toast.add({ type: "error", title: "Passphrases do not match." });
      return;
    }
    const res = await fetch("/api/backup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase: backupPass }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast.add({
        type: "error",
        title: err.detail || "Backup export failed.",
      });
      return;
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") ?? "";
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match?.[1] ?? "aegis-backup.enc";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    setBackupPass("");
    setBackupConfirm("");
    toast.add({
      type: "success",
      title: `Downloaded encrypted backup ${filename}`,
    });
  }

  return (
    <>
      <PageHeader
        title="Settings"
        description="SSO login portal, log storage & retention policy, and encrypted off-server backups."
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <GlobeLockIcon className="size-4" aria-hidden />
                SSO portal
              </CardTitle>
              <StatusBadge
                look={sso.enabled ? SSO_STATE.enabled : SSO_STATE.disabled}
              />
            </div>
            <CardDescription>
              The aegis-sso login app (its own service, like this panel). One
              sign-in is valid on every project under{" "}
              {sso.cookie_domain || `.${domain || "domain"}`}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field>
              <FieldLabel htmlFor="sso-host">Portal hostname</FieldLabel>
              <Input
                id="sso-host"
                value={ssoHost}
                onChange={(e) => setSSOHost(e.target.value)}
                placeholder={domain ? `auth.${domain}` : "auth.example.com"}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sso-ttl">
                Session lifetime (hours)
              </FieldLabel>
              <Input
                id="sso-ttl"
                value={ttlHours}
                onChange={(e) => setTtlHours(e.target.value)}
              />
              <FieldDescription>Default: 168 hours (7 days).</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="sso-port">Portal port</FieldLabel>
              <Input
                id="sso-port"
                inputMode="numeric"
                value={portalPort}
                onChange={(e) => setPortalPort(e.target.value)}
              />
              <FieldDescription>
                Where the aegis-sso app listens on 127.0.0.1.
              </FieldDescription>
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton
                onAction={() =>
                  saveSSO().catch((err: unknown) =>
                    toast.add({
                      type: "error",
                      title:
                        err instanceof Error && err.message
                          ? err.message
                          : "Could not update SSO.",
                    }),
                  )
                }
              >
                {sso.enabled ? "Save & reload Caddy" : "Set up SSO portal"}
              </ActionButton>
              {sso.enabled ? (
                <Button variant="outline" onClick={() => setDisableOpen(true)}>
                  Turn off
                </Button>
              ) : null}
            </div>
            {portalEnv.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    Portal .env (/opt/aegis-sso/.env)
                  </span>
                  <CopyButton
                    value={portalEnv.join("\n")}
                    label="Portal environment"
                  />
                </div>
                <CodeBlock size="sm">
                  <CodeBlockContent>{portalEnv.join("\n")}</CodeBlockContent>
                </CodeBlock>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HardDriveDownloadIcon className="size-4" aria-hidden />
              Encrypted Backup
            </CardTitle>
            <CardDescription>
              Exports a consistent SQLite snapshot and server Root CA keys
              encrypted with Argon2id + XChaCha20-Poly1305.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field>
              <FieldLabel htmlFor="bkp-pass">Backup passphrase</FieldLabel>
              <Input
                id="bkp-pass"
                type="password"
                value={backupPass}
                onChange={(e) => setBackupPass(e.target.value)}
                placeholder="At least 8 characters"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bkp-confirm">Confirm passphrase</FieldLabel>
              <Input
                id="bkp-confirm"
                type="password"
                value={backupConfirm}
                onChange={(e) => setBackupConfirm(e.target.value)}
              />
            </Field>
            <ActionButton
              icon={<DownloadIcon aria-hidden />}
              onAction={downloadBackup}
            >
              Download encrypted backup
            </ActionButton>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <FileTextIcon className="size-4" aria-hidden />
                Log storage & retention
              </CardTitle>
              <CardDescription>
                Directory:{" "}
                <span className="font-mono">
                  {logs.log_dir || "/var/log/aegis"}
                </span>{" "}
                · Audit DB: {num(logs.audit_stats.count)} entries (
                {formatBytes(logs.audit_stats.bytes)}) · Daemon/auth:{" "}
                {num(logs.daemon_logs.files)} file(s) (
                {formatBytes(logs.daemon_logs.bytes)}) · Caddy access:{" "}
                {num(logs.caddy_logs.files)} file(s) (
                {formatBytes(logs.caddy_logs.bytes)})
              </CardDescription>
            </div>
            <ActionButton
              variant="outline"
              icon={<Trash2Icon aria-hidden />}
              onAction={() =>
                pruneLogsNow().catch((err: unknown) =>
                  toast.add({
                    type: "error",
                    title:
                      err instanceof Error && err.message
                        ? err.message
                        : "Could not prune logs.",
                  }),
                )
              }
            >
              Prune now
            </ActionButton>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="log-audit-ttl">
                  Audit log TTL (days)
                </FieldLabel>
                <Input
                  id="log-audit-ttl"
                  inputMode="numeric"
                  value={auditTTLDays}
                  onChange={(e) => setAuditTTLDays(e.target.value)}
                />
                <FieldDescription>0 = keep forever. Default 90.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="log-audit-max">
                  Audit log max size (MB)
                </FieldLabel>
                <Input
                  id="log-audit-max"
                  inputMode="numeric"
                  value={auditMaxMB}
                  onChange={(e) => setAuditMaxMB(e.target.value)}
                />
                <FieldDescription>SQLite cap. Default 50 MB.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="log-file-ttl">
                  File & Caddy log TTL (days)
                </FieldLabel>
                <Input
                  id="log-file-ttl"
                  inputMode="numeric"
                  value={logTTLDays}
                  onChange={(e) => setLogTTLDays(e.target.value)}
                />
                <FieldDescription>Default 30 days.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="log-file-max">
                  Max size per file (MB)
                </FieldLabel>
                <Input
                  id="log-file-max"
                  inputMode="numeric"
                  value={logMaxSizeMB}
                  onChange={(e) => setLogMaxSizeMB(e.target.value)}
                />
                <FieldDescription>Rotates when reached. Default 25 MB.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="log-total-max">
                  Max total size per stream (MB)
                </FieldLabel>
                <Input
                  id="log-total-max"
                  inputMode="numeric"
                  value={logMaxTotalMB}
                  onChange={(e) => setLogMaxTotalMB(e.target.value)}
                />
                <FieldDescription>
                  Oldest rotated files deleted first. Default 200 MB.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="log-caddy-access">
                  Caddy HTTP access logs
                </FieldLabel>
                {/* As tall as the inputs beside it, so the switch sits on
                    their row and the description lines up with theirs. */}
                <div className="flex h-8 items-center gap-2.5">
                  <Switch
                    id="log-caddy-access"
                    checked={caddyAccessLogs}
                    onCheckedChange={setCaddyAccessLogs}
                  />
                  <label
                    htmlFor="log-caddy-access"
                    className="cursor-pointer text-sm select-none"
                  >
                    {caddyAccessLogs ? "Enabled" : "Disabled"}
                  </label>
                </div>
                <FieldDescription>
                  Writes rolling JSON access logs per site.
                </FieldDescription>
              </Field>
            </div>
            <ActionButton
              onAction={() =>
                saveLogPolicy().catch((err: unknown) =>
                  toast.add({
                    type: "error",
                    title:
                      err instanceof Error && err.message
                        ? err.message
                        : "Could not save log policy.",
                  }),
                )
              }
            >
              Save retention policy
            </ActionButton>
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title="Turn off the SSO portal?"
        description="Removes the portal's site from Caddy. Projects that use SSO must stop using it first. Stop the aegis-sso container afterwards."
        action="Turn off SSO"
        onConfirm={async () => {
          const updated = await aegisApi.ssoDisable();
          setSSO(updated);
          setDisableOpen(false);
          toast.add({
            type: "success",
            title: "Turned off the SSO portal.",
          });
        }}
      />
    </>
  );
}
