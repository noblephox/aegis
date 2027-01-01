"use client";

import { useEffect, useRef, useState } from "react";
import { NetworkIcon } from "lucide-react";

import { ADDRESS_STATUS } from "@/app/(panel)/_components/domain-status";
import { ActionButton } from "@/components/kit/action-button";
import { CopyButton } from "@/components/kit/copy-button";
import { Segmented } from "@/components/kit/segmented";
import { StatusBadge } from "@/components/kit/status-badge";
import { Button } from "@/components/ui/button";
import {
  CARD_BLEED,
  CARD_INSET,
  Card,
  CardContent,
  CardDescription,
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
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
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
export function SettingsAddressesCard({
  initial,
  onEdits,
}: {
  initial: Addresses;
  onEdits: (labels: string[]) => void;
}) {
  // What this card itself last got; a poll that was sent later replaces it.
  const [own, setOwn] = useState({ addresses: initial, at: 0 });
  const poll = usePoll(() => aegisApi.addressesGet(), {
    every: 30_000,
  });
  if (poll.data && poll.requestedAt && poll.requestedAt > own.at)
    setOwn({ addresses: poll.data, at: poll.requestedAt });
  const { addresses } = own;
  // Only what was changed here: the rest follows the server.
  const [drafts, setDrafts] = useState<Drafts>({ ipv4: null, ipv6: null });
  const unsaved = FAMILIES.filter(([family]) =>
    differs(drafts[family], addresses[family]),
  ).map(([, label]) => `${label} address`);
  const reported = unsaved.join("|");
  useEffect(() => {
    onEdits(reported ? reported.split("|") : []);
    // `onEdits` is new at every render of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reported]);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2">
          <NetworkIcon className="size-4" aria-hidden />
          This server&apos;s addresses
        </CardTitle>
        {poll.error ? (
          <CardDescription role="status">
            Could not check again: {poll.error.replace(/\.$/, "")}. This is how
            it was before.
          </CardDescription>
        ) : null}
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
                onSaved={(saved, sent) => {
                  // The other one may have been saved meanwhile, too.
                  setOwn((was) => ({
                    addresses: { ...was.addresses, [family]: saved[family] },
                    at: Date.now(),
                  }));
                  // What was typed while it was on its way stays.
                  setDrafts((all) =>
                    all[family] === sent || !differs(all[family], saved[family])
                      ? { ...all, [family]: null }
                      : all,
                  );
                }}
                onRefused={() =>
                  // Put back while it was on its way: no edit any more.
                  setDrafts((all) =>
                    differs(all[family], addresses[family])
                      ? all
                      : { ...all, [family]: null },
                  )
                }
              />
            </li>
          ))}
        </ul>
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
  onRefused,
}: {
  family: AddressFamily;
  label: string;
  saved: ServerAddress;
  typed: Draft | null;
  onTyped: (typed: Draft | null) => void;
  /** The answer, and the draft that it answers. */
  onSaved: (addresses: Addresses, sent: Draft | null) => void;
  onRefused: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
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
    // Put back, it is no edit: the row follows the server again. While a save
    // runs it is one: the answer brings what was sent.
    setTyped(busyRef.current || differs(next, saved) ? next : null);
    setError(null);
  };

  async function save() {
    if (busyRef.current) return;
    const address = now.address.trim();
    const wrong = now.mode === "set" ? addressProblem(family, address) : null;
    setError(wrong);
    if (wrong) {
      document.getElementById(inputId)?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      onSaved(
        await aegisApi.addressesSet({ [family]: { mode: now.mode, address } }),
        typed,
      );
      setDone((n) => n + 1);
      toast.add({ type: "success", title: `Saved the ${label} address` });
    } catch (err) {
      setError(plainSaveReason(err));
      onRefused();
    } finally {
      busyRef.current = false;
      setBusy(false);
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
      <Field
        className="@container"
        data-invalid={Boolean(error && changed) || undefined}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {now.mode === "set" ? (
            // Its field is the input then, and errors are read there.
            <FieldLabel htmlFor={inputId} className="w-10 shrink-0">
              {label}
            </FieldLabel>
          ) : (
            <span className="w-10 shrink-0 text-sm font-medium">{label}</span>
          )}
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
              <>
                <Input
                  id={inputId}
                  aria-label={`${label} address`}
                  aria-invalid={Boolean(error && changed) || undefined}
                  className="max-w-96 font-mono"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={now.address}
                  onChange={(e) =>
                    edit({ mode: "set", address: e.target.value })
                  }
                />
                {changed || !inUse ? null : (
                  <StatusBadge
                    className="ml-2"
                    look={ADDRESS_STATUS[saved.check.state]}
                  />
                )}
              </>
            ) : now.mode === "off" ? (
              <span className="text-sm text-muted-foreground">Not used</span>
            ) : inUse ? (
              <>
                <span className="truncate font-mono text-sm" translate="no">
                  {inUse}
                </span>
                <CopyButton value={inUse} label={`${label} address`} />
                {changed ? null : (
                  <StatusBadge
                    className="ml-1"
                    look={ADDRESS_STATUS[saved.check.state]}
                  />
                )}
              </>
            ) : (
              <span className="text-sm text-muted-foreground">None found</span>
            )}
          </div>
          <div className="ml-auto flex min-h-8 shrink-0 items-center gap-2">
            {changed || busy ? (
              <>
                <Button
                  variant="outline"
                  disabled={busy}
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
            ) : null}
          </div>
        </div>
        {error && changed ? (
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
