"use client";

import { useRef, useState } from "react";
import {
  GlobeIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  TerminalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";

import {
  OneTimeCommand,
  secretReveal,
  useSecretGuard,
} from "@/app/(panel)/_components/one-time-secret";
import {
  SshDialog,
  SshTargetDialog,
} from "@/app/(panel)/_components/server-ssh";
import { SERVER_STATUS } from "@/app/(panel)/_components/server-status";
import { useOpenNew } from "@/app/(panel)/_components/use-open-new";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { Definition, DefinitionList } from "@/components/kit/definition";
import { EntityChip } from "@/components/kit/entity-chip";
import { DialogError } from "@/components/kit/form-errors";
import { CardGrid, CardStack } from "@/components/kit/layout";
import { PageHeader } from "@/components/kit/page-header";
import { OverflowList } from "@/components/kit/overflow-list";
import { RowMenu } from "@/components/kit/row-menu";
import { EmptyState } from "@/components/kit/states";
import { StatusBadge, statusOf } from "@/components/kit/status-badge";
import { Time } from "@/components/kit/time";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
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
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
import {
  aegisApi,
  versionLabel,
  type AegisProject,
  type AegisServer,
  type JoinCommand,
  type ServersResponse,
  type SshGate,
} from "@/lib/aegis-api";
import { nameList } from "@/lib/selection";
import { nameProblem } from "@/lib/identifier";
import { plainReason, plainSaveReason, plainThrow } from "@/lib/plain-error";

const INSTALL = "sudo aegis modules install tunnel";

export function ServersScreen({
  initial,
  projects,
}: {
  initial: ServersResponse;
  /** To say more about a project on a server than its name. */
  projects: AegisProject[];
}) {
  // What this page itself last got; a poll that was sent later replaces it.
  const [own, setOwn] = useState({ data: initial, at: 0 });
  const waiting = own.data.servers.some((s) => s.state === "waiting");
  const poll = usePoll(() => aegisApi.serversList(), {
    every: waiting ? 3_000 : 10_000,
    delayFirst: true,
  });
  if (poll.data && poll.requestedAt && poll.requestedAt > own.at)
    setOwn({ data: poll.data, at: poll.requestedAt });
  const { tunnel, servers } = own.data;

  // "" adds a server, a name gets that one a new command.
  const [joining, setJoining] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [sshHelp, setSshHelp] = useState(false);
  const [sshOf, setSshOf] = useState<string | null>(null);
  const gate = tunnel.enabled ? tunnel.ssh : undefined;

  useOpenNew(() => {
    if (tunnel.enabled) setJoining("");
  });

  async function reload() {
    const at = Date.now();
    setOwn({ data: await aegisApi.serversList(), at });
  }
  async function refresh() {
    try {
      await reload();
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }
  const joined = joining
    ? servers.find((s) => s.name === joining)?.state === "connected"
    : false;

  return (
    <>
      <PageHeader
        title="Servers"
        actions={
          <div className="flex items-center gap-2">
            <ActionButton
              variant="outline"
              icon={<RefreshCwIcon aria-hidden />}
              onAction={refresh}
            >
              Refresh
            </ActionButton>
            {gate ? (
              <Button variant="outline" onClick={() => setSshHelp(true)}>
                <KeyRoundIcon aria-hidden />
                SSH access
              </Button>
            ) : null}
            {tunnel.enabled ? (
              <Button onClick={() => setJoining("")}>
                <PlusIcon aria-hidden />
                Add server
              </Button>
            ) : null}
          </div>
        }
      />

      <CardStack>
        {tunnel.enabled && tunnel.error ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>Other servers can&apos;t connect</AlertTitle>
            <AlertDescription>{tunnel.error}</AlertDescription>
          </Alert>
        ) : null}

        {gate?.enabled && gate.error ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>SSH to other servers does not work</AlertTitle>
            <AlertDescription>{gate.error}</AlertDescription>
          </Alert>
        ) : null}

        {!tunnel.enabled ? (
          <EmptyState
            icon={ServerIcon}
            title="The tunnel is not installed"
            description="Other servers connect through it, also from home and without a public address. Install it on this server first:"
            action={
              <span className="flex items-center gap-1 font-mono text-sm">
                {INSTALL}
                <CopyButton value={INSTALL} label="command" size="icon-xs" />
              </span>
            }
          />
        ) : servers.length === 0 ? (
          <EmptyState
            icon={ServerIcon}
            title="No other servers"
            description="Add one, and projects can use apps that run there. It needs no public address and no open port."
          />
        ) : (
          <CardGrid cols={2} min="24rem" density="entries">
            {servers.map((s) => (
              <ServerCard
                key={s.name}
                server={s}
                projects={projects}
                gate={gate?.enabled ? gate : undefined}
                onSsh={() => setSshOf(s.name)}
                onCommand={() => setJoining(s.name)}
                onRemove={() => {
                  if (s.projects.length === 0) setRemoving(s.name);
                  else
                    toast.add({
                      type: "error",
                      title: `${s.name} is still in use`,
                      description: `By ${nameList(
                        s.projects.map((p) => p.name),
                        3,
                      )}. Move them to another server first.`,
                    });
                }}
              />
            ))}
          </CardGrid>
        )}
      </CardStack>

      <JoinDialog
        name={joining}
        joined={joined}
        again={Boolean(servers.find((s) => s.name === joining)?.last_seen)}
        onNamed={setJoining}
        onMade={() => void reload().catch(() => {})}
        onClose={() => setJoining(null)}
      />

      {gate ? (
        <>
          <SshDialog open={sshHelp} onOpenChange={setSshHelp} gate={gate} />
          <SshTargetDialog
            server={servers.find((s) => s.name === sshOf) ?? null}
            onClose={() => setSshOf(null)}
            onSaved={(data, at) => setOwn({ data, at })}
          />
        </>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing ?? "server"}?`}
        description="It can no longer connect here. To take the agent off that machine too, run there: sudo aegis agent leave"
        action="Remove server"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await aegisApi.serverDelete(removing);
          } catch (err) {
            throw plainThrow(err);
          }
          toast.add({ type: "success", title: `Removed ${removing}` });
          await reload().catch(() => {});
        }}
      />
    </>
  );
}

function ServerCard({
  server: s,
  projects,
  gate,
  onSsh,
  onCommand,
  onRemove,
}: {
  server: AegisServer;
  projects: AegisProject[];
  /** The way for SSH, while there is one. */
  gate?: SshGate;
  onSsh: () => void;
  onCommand: () => void;
  onRemove: () => void;
}) {
  // Without its command it is no use: then that is the thing to do here.
  const joining = s.state === "waiting" || s.state === "expired";
  const silent = s.projects.filter((p) => p.error);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex flex-wrap items-center gap-2">
          {s.name}
          <StatusBadge look={statusOf(SERVER_STATUS, s.state)} />
        </CardTitle>
        <CardAction>
          <RowMenu
            label={`Actions for ${s.name}`}
            size="icon"
            items={[
              // Also where the card has a button for it: every card has the
              // same corner, never a red one.
              {
                label: "New command",
                icon: TerminalIcon,
                onSelect: onCommand,
              },
              ...(gate
                ? [
                    {
                      label: "SSH access",
                      icon: KeyRoundIcon,
                      onSelect: onSsh,
                    },
                  ]
                : []),
              {
                label: "Remove",
                icon: Trash2Icon,
                destructive: "dialog",
                onSelect: onRemove,
              },
            ]}
          />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        <DefinitionList columns={2}>
          <Definition label="Projects on it" span>
            {s.projects.length === 0 ? (
              <span className="text-muted-foreground">None yet</span>
            ) : (
              <OverflowList
                lines={2}
                noun="projects"
                texts={s.projects.map((p) => `${p.name} ${p.upstream}`)}
              >
                {s.projects.map((p) => (
                  <EntityChip
                    key={p.name}
                    icon={GlobeIcon}
                    href={projectHref(projects, p.name)}
                    trailing={p.upstream}
                  >
                    {p.name}
                  </EntityChip>
                ))}
              </OverflowList>
            )}
          </Definition>
          {joining || !gate ? null : (
            <Definition label="SSH" span>
              {s.ssh ? (
                <span className="flex items-center gap-1">
                  <span
                    className="min-w-0 font-mono [overflow-wrap:anywhere]"
                    translate="no"
                  >
                    {s.name}.{gate.host}
                  </span>
                  <CopyButton
                    value={`${s.name}.${gate.host}`}
                    label={`SSH address of ${s.name}`}
                    size="icon-xs"
                  />
                </span>
              ) : (
                <span className="text-muted-foreground">Not reachable</span>
              )}
            </Definition>
          )}
          {joining ? null : (
            <>
              <Definition label="Last seen">
                {s.state === "connected" ? (
                  "Now"
                ) : (
                  <Time iso={s.last_seen} empty="Never" />
                )}
              </Definition>
              <Definition label="Aegis">
                {s.version ? versionLabel(s.version) : "—"}
              </Definition>
            </>
          )}
        </DefinitionList>
        {silent.length > 0 && s.state === "connected" ? (
          <p className="text-sm text-danger-fg">
            {silent.map((p) => p.name).join(", ")}: the app does not answer
          </p>
        ) : null}
        {joining ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {s.state === "waiting" && s.join_expires ? (
                <>
                  The command to run there works until{" "}
                  <Time iso={s.join_expires} />
                </>
              ) : (
                "Its command was not used within an hour"
              )}
            </p>
            <Button
              variant="outline"
              aria-label={`New command for ${s.name}`}
              onClick={onCommand}
            >
              <TerminalIcon aria-hidden />
              New command
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function projectHref(projects: AegisProject[], name: string) {
  const p = projects.find((x) => x.name === name);
  return p ? `/projects/${p.id}` : "/projects";
}

/** Makes the command that joins a server and shows it once. */
function JoinDialog({
  name,
  joined,
  again,
  onNamed,
  onMade,
  onClose,
}: {
  /** null: closed; "": a new server; else a new command for that one. */
  name: string | null;
  /** The server is connected. */
  joined: boolean;
  /** It was connected before. */
  again: boolean;
  onNamed: (name: string) => void;
  onMade: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [made, setMade] = useState<JoinCommand | null>(null);
  const [copied, setKept] = useState(false);
  // Connected already when the command was made: then that says nothing about it.
  const [wasJoined, setWasJoined] = useState(false);
  const used = joined && !wasJoined;
  const kept = copied || used; // once it is used, nobody needs it
  const [error, setError] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const guard = useSecretGuard({
    open: name !== null,
    onOpenChange: (open) => {
      if (!open) onClose();
    },
    busy,
    held: made !== null && !kept,
  });

  async function make() {
    if (busyRef.current || name === null) return;
    const wanted = typed.trim().toLowerCase();
    setError(null);
    if (!name) {
      const wrong = nameProblem(wanted);
      setNameErr(wrong);
      if (wrong) {
        document.getElementById("server-name")?.focus();
        return;
      }
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const res = name
        ? await aegisApi.serverToken(name)
        : await aegisApi.serverAdd(wanted);
      setWasJoined(joined);
      setMade(res);
      onNamed(res.name);
      onMade();
    } catch (err) {
      setError(plainSaveReason(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function copyCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      toast.add({ type: "error", title: "Could not copy command" });
      return false;
    }
    setKept(true);
  }

  return (
    <Dialog
      open={name !== null}
      onOpenChange={guard.onOpenChange}
      onOpenChangeComplete={(open) => {
        if (open) return;
        setTyped("");
        setMade(null);
        setKept(false);
        setError(null);
        setNameErr(null);
      }}
    >
      <DialogContent size="lg">
        {made ? (
          secretReveal({
            guard,
            kept,
            title: `Connect ${made.name}`,
            line: used
              ? `${made.name} is connected.`
              : "Run this command on that server. It works once, within an hour.",
            missing:
              "Copy the command first: it is not shown again. You can make a new one later.",
            leave: "Close without copying",
            children: (
              <OneTimeCommand
                value={made.command}
                onKept={() => setKept(true)}
              />
            ),
            copy: (
              <CopyButton
                variant="default"
                text="Copy command"
                label="command"
                value={made.command}
                onCopy={copyCommand}
              />
            ),
          })
        ) : (
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              void make();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {name ? `New command for ${name}` : "Add a server"}
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <DialogError message={error} />
              <DialogDescription>
                {name
                  ? again
                    ? "For a server that was set up anew. The present connection stays until the command is run."
                    : "The former command stops working."
                  : "You get one command to run there. The server needs no public address and no open port."}
              </DialogDescription>

              {name ? null : (
                <Field data-invalid={Boolean(nameErr) || undefined}>
                  <FieldLabel htmlFor="server-name">Name</FieldLabel>
                  <Input
                    id="server-name"
                    aria-invalid={Boolean(nameErr) || undefined}
                    aria-describedby={nameErr ? "server-name-error" : undefined}
                    value={typed}
                    onChange={(e) => {
                      setTyped(e.target.value);
                      setNameErr(null);
                      setError(null);
                    }}
                    autoCapitalize="none"
                  />
                  {nameErr ? (
                    <FieldError id="server-name-error">{nameErr}</FieldError>
                  ) : (
                    <FieldDescription>
                      Small letters, digits, dots, hyphens and underscores.
                    </FieldDescription>
                  )}
                </Field>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={guard.close}
              >
                Cancel
              </Button>
              <ActionButton type="submit" busy={busy}>
                Make command
              </ActionButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
