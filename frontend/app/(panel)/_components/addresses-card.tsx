"use client";

import { useEffect, useRef, useState } from "react";

import { ADDRESS_STATUS } from "@/app/(panel)/_components/domain-status";
import { ActionButton } from "@/components/kit/action-button";
import { CopyButton } from "@/components/kit/copy-button";
import { LeaveGuardDialog, useLeaveGuard } from "@/components/kit/leave-guard";
import { Segmented } from "@/components/kit/segmented";
import { StatusBadge } from "@/components/kit/status-badge";
import { Button } from "@/components/ui/button";
import {
  CARD_BLEED,
  CARD_INSET,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  aegisApi,
  type AddressFamily,
  type Addresses,
  type ServerAddress,
} from "@/lib/aegis-api";
import { addressProblem } from "@/lib/addresses";
import { plainSaveReason } from "@/lib/plain-error";
import { cn } from "@/lib/utils";

const FAMILIES: [AddressFamily, string][] = [
  ["ipv4", "IPv4"],
  ["ipv6", "IPv6"],
];

/** Where names should lead: this server's own two addresses. */
export function AddressesCard({
  addresses,
  onSaved,
}: {
  addresses: Addresses;
  onSaved: (addresses: Addresses) => void;
}) {
  // Only what was changed here: the rest follows the server.
  const [drafts, setDrafts] = useState<Drafts>({ ipv4: null, ipv6: null });
  const unsaved = FAMILIES.filter(([family]) =>
    differs(drafts[family], addresses[family]),
  ).map(([, label]) => `${label} address`);
  const guard = useLeaveGuard(unsaved.length > 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">This server&apos;s addresses</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className={cn("divide-y border-t", CARD_BLEED)}>
          {FAMILIES.map(([family, label]) => (
            <li key={family} className={cn("py-3", CARD_INSET)}>
              <Address
                family={family}
                label={label}
                saved={addresses[family]}
                typed={drafts[family]}
                onTyped={(typed) =>
                  setDrafts((all) => ({ ...all, [family]: typed }))
                }
                onSaved={onSaved}
              />
            </li>
          ))}
        </ul>
        <LeaveGuardDialog guard={guard} changes={unsaved} />
      </CardContent>
    </Card>
  );
}

type Draft = Pick<ServerAddress, "mode" | "address">;
type Drafts = Record<AddressFamily, Draft | null>;

const differs = (typed: Draft | null, saved: ServerAddress) =>
  typed !== null &&
  (typed.mode !== saved.mode ||
    (typed.mode === "set" && typed.address.trim() !== saved.address));

function Address({
  family,
  label,
  saved,
  typed,
  onTyped: setTyped,
  onSaved,
}: {
  family: AddressFamily;
  label: string;
  saved: ServerAddress;
  typed: Draft | null;
  onTyped: (typed: Draft | null) => void;
  onSaved: (addresses: Addresses) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Save and Discard go when they are done: the focus stays in the row.
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (!done) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const row = form.current;
    (
      row?.querySelector<HTMLElement>("input") ??
      row?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")
    )?.focus();
  }, [done]);
  const now = typed ?? saved;
  const changed = differs(typed, saved);
  const inUse =
    now.mode === "set" ? now.address : now.mode === "auto" ? saved.found : "";
  /** Whether the saved one has a line under it. */
  const told =
    saved.mode === "set" || (saved.mode === "auto" && saved.found !== "");
  const inputId = `address-${family}`;
  const edit = (next: Draft) => {
    setTyped(next);
    setError(null);
  };

  async function save() {
    const address = now.address.trim();
    const wrong = now.mode === "set" ? addressProblem(family, address) : null;
    setError(wrong);
    if (wrong) {
      document.getElementById(inputId)?.focus();
      return;
    }
    try {
      onSaved(
        await aegisApi.addressesSet({ [family]: { mode: now.mode, address } }),
      );
      setTyped(null);
      setDone((n) => n + 1);
      toast.add({ type: "success", title: `Saved the ${label} address` });
    } catch (err) {
      setError(plainSaveReason(err));
    }
  }

  return (
    <form
      ref={form}
      method="dialog"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) void save();
      }}
    >
      <Field className="@container" data-invalid={Boolean(error) || undefined}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <span className="w-10 shrink-0 text-sm font-medium">{label}</span>
          <Segmented<ServerAddress["mode"]>
            label={`${label} address`}
            value={now.mode}
            onChange={(mode) =>
              // A typed one starts from the one that was found.
              edit({ mode, address: now.address || saved.found })
            }
            options={[
              { value: "auto", label: "Automatic" },
              { value: "set", label: "Set" },
              { value: "off", label: "Off" },
            ]}
          />
          <div className="flex min-h-8 min-w-48 flex-1 items-center gap-1">
            {now.mode === "set" ? (
              <Input
                id={inputId}
                aria-label={`${label} address`}
                aria-invalid={Boolean(error) || undefined}
                className="max-w-96 font-mono"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                value={now.address}
                onChange={(e) => edit({ mode: "set", address: e.target.value })}
              />
            ) : now.mode === "off" ? (
              <span className="text-sm text-muted-foreground">Not used</span>
            ) : inUse ? (
              <>
                <span className="truncate font-mono text-sm" translate="no">
                  {inUse}
                </span>
                <CopyButton value={inUse} label={`${label} address`} />
              </>
            ) : (
              <span className="text-sm text-muted-foreground">None found</span>
            )}
          </div>
          {/* In the badge's place: what is not saved has no state yet. */}
          <div className="ml-auto flex min-h-8 shrink-0 items-center gap-2">
            {changed ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    setTyped(null);
                    setError(null);
                    setDone((n) => n + 1);
                  }}
                >
                  Discard
                </Button>
                <ActionButton onAction={save}>Save</ActionButton>
              </>
            ) : inUse ? (
              <StatusBadge look={ADDRESS_STATUS[saved.check.state]} />
            ) : null}
          </div>
        </div>
        {error ? (
          <FieldError>{error}</FieldError>
        ) : told && saved.check.detail ? (
          // It is about the saved one; its room stays, or the card would jump.
          <FieldDescription className={cn(changed && "invisible")}>
            {saved.check.detail}
          </FieldDescription>
        ) : null}
      </Field>
    </form>
  );
}
