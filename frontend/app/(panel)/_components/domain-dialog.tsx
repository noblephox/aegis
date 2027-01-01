"use client";

import { useRef, useState } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { DialogError } from "@/components/kit/form-errors";
import { LeaveGuardDialog, useCloseGuard } from "@/components/kit/leave-guard";
import { Segmented } from "@/components/kit/segmented";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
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
  type AegisDomain,
  type DomainsResponse,
} from "@/lib/aegis-api";
import { isConflict, plainSaveReason } from "@/lib/plain-error";
import { isDomain } from "@/lib/project-check";

type Dns = AegisDomain["dns"];

const TOKENS = "https://dash.cloudflare.com/profile/api-tokens";

/** Who proves to the certificate authority that a name is ours. */
export const CERTIFICATE_WAYS: {
  value: AegisDomain["certificates"];
  label: string;
}[] = [
  { value: "cloudflare", label: "Cloudflare" },
  { value: "port80", label: "Port 80" },
];
export const certificateHint = (way: AegisDomain["certificates"]) =>
  way === "cloudflare"
    ? "Aegis gets them through a DNS record. Port 80 can stay closed."
    : "Caddy gets them. Port 80 has to be open to the internet.";

/** A new domain (`name` is typed), or the Cloudflare token of one that is here. */
export type Editing = {
  domain: AegisDomain | null;
  /** What a new one may be called. */
  name?: string;
};

/** Adds a domain, or gives one that is here a Cloudflare token. */
export function DomainDialog({
  editing,
  known,
  ips,
  returnFocus,
  onClose,
  onSaved,
  onConflict,
}: {
  editing: Editing | null;
  /** The domains that are here. */
  known: string[];
  ips: string[];
  /** The id of the field to go back to, when no button opened it. */
  returnFocus?: string;
  onClose: () => void;
  onSaved: (data: DomainsResponse, name: string) => void;
  /** Somebody else changed it meanwhile; the dialog stays and says so. */
  onConflict?: () => void;
}) {
  const domain = editing?.domain ?? null;
  const [name, setName] = useState("");
  const [dns, setDns] = useState<Dns>("manual");
  const [certificates, setCertificates] =
    useState<AegisDomain["certificates"]>("port80");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  // What is wrong with a field stands under it.
  const [wrong, setWrong] = useState<Partial<Record<"name" | "token", string>>>(
    {},
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // It opens on what is there now.
  const [shown, setShown] = useState<Editing | null>(null);
  if (editing && editing !== shown) {
    setShown(editing);
    setName(editing.name ?? "");
    setDns(editing.domain ? "cloudflare" : "manual");
    setCertificates("port80");
    setToken("");
    setError(null);
    setWrong({});
  }
  const title = !shown?.domain
    ? "Add a domain"
    : shown.domain.dns === "cloudflare"
      ? "Change the Cloudflare token"
      : `Connect ${shown.domain.name} to Cloudflare`;
  const changes = [
    ...(name.trim() !== (shown?.name ?? "") ? ["Domain"] : []),
    ...(!shown?.domain && dns !== "manual" ? ["DNS records"] : []),
    ...(token.trim() ? ["API token"] : []),
  ];
  const guard = useCloseGuard({
    open: editing !== null,
    onOpenChange: (open) => {
      if (!open) onClose();
    },
    dirty: changes.length > 0,
  });

  async function save() {
    if (busyRef.current) return;
    const target = domain?.name ?? name.trim().toLowerCase().replace(/\.$/, "");
    const now = {
      ...(!isDomain(target)
        ? { name: "Enter the domain alone, like example.org" }
        : !domain && known.includes(target)
          ? { name: `${target} is here already` }
          : {}),
      ...(dns === "cloudflare" && !token.trim()
        ? { token: "Paste a Cloudflare API token" }
        : {}),
    };
    setWrong(now);
    if (now.name || now.token) {
      setError(null);
      document
        .getElementById(now.name && !domain ? "domain-name" : "domain-token")
        ?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await aegisApi.domainSet(target, {
        dns,
        new: domain === null,
        ...(dns === "cloudflare" ? { token: token.trim() } : {}),
        ...(dns === "cloudflare" && !domain ? { certificates } : {}),
      });
      toast.add({
        type: "success",
        title: domain ? `The token works for ${target}` : `Added ${target}`,
      });
      setToken("");
      onClose();
      onSaved(saved, target);
    } catch (err) {
      setError(plainSaveReason(err));
      if (isConflict(err)) onConflict?.();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onOpenChange={(open) => {
        if (!open && busy) return;
        guard.onOpenChange(open);
      }}
    >
      <DialogContent
        finalFocus={
          returnFocus
            ? () => document.getElementById(returnFocus) ?? true
            : undefined
        }
      >
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogError message={error} />
            {shown?.domain ? null : (
              <Field data-invalid={Boolean(wrong.name) || undefined}>
                <FieldLabel htmlFor="domain-name">Domain</FieldLabel>
                <Input
                  id="domain-name"
                  value={name}
                  aria-invalid={Boolean(wrong.name) || undefined}
                  aria-describedby={
                    wrong.name ? "domain-name-error" : undefined
                  }
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                    setWrong((all) => ({ ...all, name: undefined }));
                  }}
                  placeholder="example.org"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                {wrong.name ? (
                  <FieldError id="domain-name-error">{wrong.name}</FieldError>
                ) : null}
              </Field>
            )}
            {shown?.domain ? null : (
              <Field>
                <FieldLabel id="domain-dns-label">DNS records</FieldLabel>
                <Segmented<Dns>
                  label="DNS records"
                  labelledBy="domain-dns-label"
                  value={dns}
                  onChange={(v) => {
                    setDns(v);
                    setError(null);
                    setWrong({});
                  }}
                  options={[
                    { value: "cloudflare", label: "Aegis makes them" },
                    { value: "manual", label: "By hand" },
                  ]}
                />
                <FieldDescription>
                  {dns === "cloudflare"
                    ? "At Cloudflare: Aegis makes a record for every name that a project uses, and removes only those it made."
                    : `Point each name to ${ips.join(" and ") || "this server's public address"}, or all at once with one record for *.${name.trim() || "example.org"}.`}
                </FieldDescription>
              </Field>
            )}
            {dns === "cloudflare" ? (
              <Field data-invalid={Boolean(wrong.token) || undefined}>
                <FieldLabel htmlFor="domain-token">
                  Cloudflare API token
                </FieldLabel>
                <Input
                  id="domain-token"
                  type="password"
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  value={token}
                  aria-invalid={Boolean(wrong.token) || undefined}
                  aria-describedby={
                    wrong.token ? "domain-token-error" : undefined
                  }
                  onChange={(e) => {
                    setToken(e.target.value);
                    setError(null);
                    setWrong((all) => ({ ...all, token: undefined }));
                  }}
                />
                {wrong.token ? (
                  <FieldError id="domain-token-error">{wrong.token}</FieldError>
                ) : null}
                <FieldDescription>
                  Make one at Cloudflare under My Profile, API Tokens, with the
                  permission Zone / DNS / Edit for this domain.
                </FieldDescription>
                <div>
                  <Button
                    variant="outline"
                    render={
                      <a
                        href={TOKENS}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                    nativeButton={false}
                  >
                    <ExternalLinkIcon aria-hidden />
                    Open Cloudflare
                  </Button>
                </div>
              </Field>
            ) : null}
            {dns === "cloudflare" && !shown?.domain ? (
              <Field>
                <FieldLabel id="domain-certs-label">Certificates</FieldLabel>
                <Segmented<AegisDomain["certificates"]>
                  label="Certificates"
                  labelledBy="domain-certs-label"
                  value={certificates}
                  onChange={setCertificates}
                  options={CERTIFICATE_WAYS}
                />
                <FieldDescription>
                  {certificateHint(certificates)}
                </FieldDescription>
              </Field>
            ) : null}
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
              {shown?.domain ? "Check and save" : "Add domain"}
            </ActionButton>
          </DialogFooter>
        </form>
        <LeaveGuardDialog guard={guard} changes={changes} />
      </DialogContent>
    </Dialog>
  );
}
