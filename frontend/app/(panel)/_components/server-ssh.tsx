"use client";

import { useState } from "react";

import { ActionButton } from "@/components/kit/action-button";
import { CopyButton } from "@/components/kit/copy-button";
import { DialogError } from "@/components/kit/form-errors";
import { Segmented } from "@/components/kit/segmented";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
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
import {
  aegisApi,
  type AegisServer,
  type ServersResponse,
  type SshGate,
} from "@/lib/aegis-api";
import { plainSaveReason } from "@/lib/plain-error";

const TURN_ON = "sudo aegis modules install tunnel --ssh";
const USUAL = "127.0.0.1:22";

/** What makes `ssh <user>@<server>.<host>` work on somebody's computer. */
export const sshConfig = (gate: Pick<SshGate, "host" | "port">) =>
  `Host *.${gate.host}\n  ProxyJump ${gate.host}:${gate.port}`;

/** How to reach servers with SSH: once for all of them. */
export function SshDialog({
  open,
  onOpenChange,
  gate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gate: SshGate;
}) {
  const lines = gate.enabled ? sshConfig(gate) : TURN_ON;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>SSH access</DialogTitle>
          <DialogDescription>
            {gate.enabled
              ? "Put these lines in ~/.ssh/config on your computer, once for all servers."
              : "SSH to other servers is off. Turn it on with this command on this server."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <CodeBlock size="sm">
            <CodeBlockContent wrap>{lines}</CodeBlockContent>
          </CodeBlock>
          {gate.enabled ? (
            <div className="grid gap-3 text-sm">
              <p>
                Then connect with{" "}
                <span
                  className="font-mono [overflow-wrap:anywhere]"
                  translate="no"
                >
                  ssh user@server.{gate.host}
                </span>
              </p>
              <p className="text-muted-foreground">
                Users, keys and passwords stay on each server. The first visit
                asks about the key of {gate.host}:{" "}
                <span
                  className="font-mono [overflow-wrap:anywhere]"
                  translate="no"
                >
                  {gate.fingerprint}
                </span>
              </p>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Done
          </Button>
          <CopyButton
            value={lines}
            label={gate.enabled ? "SSH config" : "command"}
            text={gate.enabled ? "Copy lines" : "Copy command"}
            variant="default"
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Way = "open" | "closed";

/** Whether a server can be reached with SSH, and where its SSH server is. */
export function SshTargetDialog({
  server,
  onClose,
  onSaved,
}: {
  server: AegisServer | null;
  onClose: () => void;
  onSaved: (data: ServersResponse, at: number) => void;
}) {
  // It keeps its server while it closes.
  const [shown, setShown] = useState(server);
  const [way, setWay] = useState<Way>("open");
  const [target, setTarget] = useState(USUAL);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (server && server.name !== shown?.name) {
    setShown(server);
    setWay(server.ssh ? "open" : "closed");
    setTarget(server.ssh || USUAL);
    setError(null);
    setWrong(null);
  }

  async function save() {
    if (!shown || busy) return;
    const next = way === "open" ? target.trim() : "";
    if (way === "open" && !/^\S+:\d{1,5}$/.test(next)) {
      setWrong(`Enter an address with a port, like ${USUAL}`);
      document.getElementById("ssh-target")?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    const at = Date.now();
    try {
      onSaved(await aegisApi.serverSsh(shown.name, next), at);
      toast.add({ type: "success", title: `Saved ${shown.name}` });
      onClose();
    } catch (err) {
      setError(plainSaveReason(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={server !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setShown(null);
      }}
    >
      <DialogContent>
        <form
          className="contents"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>SSH access to {shown?.name}</DialogTitle>
            <DialogDescription>
              {way === "open"
                ? "Anyone who knows its name gets as far as its own sign-in."
                : "Nobody gets to its SSH server through Aegis. Open sessions end."}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <DialogError message={error} />
            <Field>
              <FieldLabel id="ssh-way">Through Aegis</FieldLabel>
              <Segmented<Way>
                labelledBy="ssh-way"
                label="Through Aegis"
                value={way}
                onChange={setWay}
                options={[
                  { value: "open", label: "Reachable" },
                  { value: "closed", label: "Not reachable" },
                ]}
              />
            </Field>
            {way === "open" ? (
              <Field data-invalid={Boolean(wrong) || undefined}>
                <FieldLabel htmlFor="ssh-target">
                  Address of its SSH server
                </FieldLabel>
                <Input
                  id="ssh-target"
                  className="font-mono"
                  aria-invalid={Boolean(wrong) || undefined}
                  autoCapitalize="none"
                  spellCheck={false}
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setWrong(null);
                  }}
                />
                {wrong ? (
                  <FieldError>{wrong}</FieldError>
                ) : (
                  <FieldDescription>
                    As that server sees it, usually {USUAL}.
                  </FieldDescription>
                )}
              </Field>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <ActionButton type="submit" busy={busy}>
              Save
            </ActionButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
