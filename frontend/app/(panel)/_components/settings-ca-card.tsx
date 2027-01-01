"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  DownloadIcon,
  RotateCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";

import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { CopyButton } from "@/components/kit/copy-button";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import { Tag } from "@/components/kit/tag";
import { Time } from "@/components/kit/time";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { aegisApi, type AegisUser, type CAKey } from "@/lib/aegis-api";
import {
  isRotating,
  losersOnEmergency,
  losersOnFinish,
  nameLosers,
  type CertLosers,
} from "@/lib/ca-rotation";
import { plural } from "@/lib/format";
import type { OperatorContext } from "@/lib/lockout";
import { plainReason, plainThrow } from "@/lib/plain-error";

const ROLE = defineStatuses({
  active: { tone: "ok", label: "Active" },
  retiring: { tone: "warn", label: "Retiring" },
});

/** The CA behind every client certificate, and its rotation. */
export function SettingsCACard({
  domain,
  initial,
  operator,
}: {
  domain: string;
  initial: CAKey[];
  /** The signed-in operator: finishing a rotation can cost them the panel. */
  operator: OperatorContext | null;
}) {
  const router = useRouter();
  const [keys, setKeys] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setKeys(initial);
  }
  // Read when a question names them.
  const [users, setUsers] = useState<AegisUser[]>([]);
  const [rotateMode, setRotateMode] = useState<
    "grace" | "finish" | "immediate" | null
  >(null);

  const losers: CertLosers =
    rotateMode === "finish"
      ? losersOnFinish(users, keys, operator?.username)
      : rotateMode === "immediate"
        ? losersOnEmergency(users, operator?.username)
        : { names: [], self: false };

  const hasRetiringCA = isRotating(keys);

  /** The dialog names people, so it opens on what is true now. */
  async function askRotate(mode: "finish" | "immediate") {
    try {
      const [ca, u] = await Promise.all([
        aegisApi.caList(),
        aegisApi.usersList(),
      ]);
      setKeys(ca.ca_keys);
      setUsers(u.users);
      setRotateMode(mode);
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  async function confirmRotate() {
    if (!rotateMode) return;
    const mode = rotateMode;
    try {
      setKeys((await aegisApi.caRotate(mode)).ca_keys);
    } catch (err) {
      // It may be refused because someone else rotated: show that behind it.
      void aegisApi
        .caList()
        .then((ca) => setKeys(ca.ca_keys))
        .catch(() => {});
      throw plainThrow(err);
    }
    toast.add({
      type: "success",
      title:
        mode === "grace"
          ? "Rotation started. Give everyone a new certificate, then finish it"
          : mode === "finish"
            ? "Rotation finished. The old Root CA is gone"
            : "Root CA replaced. Old certificates and sessions no longer work",
    });
    if (mode !== "immediate") router.refresh();
  }

  return (
    <>
      <Card id="root-ca" className="scroll-mt-6 lg:col-span-2">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle as="h2" className="flex items-center gap-2">
              <ShieldCheckIcon className="size-4" aria-hidden />
              Server Root CA
            </CardTitle>
            <CardDescription>Signs every client certificate.</CardDescription>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <Button
              variant="outline"
              render={<a href="/api/ca/cert" download="ca.pem" />}
              nativeButton={false}
            >
              <DownloadIcon aria-hidden />
              Download ca.pem
            </Button>
            {hasRetiringCA ? (
              <ActionButton
                variant="outline"
                onAction={() => askRotate("finish")}
              >
                Finish rotation
              </ActionButton>
            ) : (
              <Button variant="outline" onClick={() => setRotateMode("grace")}>
                <RotateCwIcon aria-hidden />
                Start rotation
              </Button>
            )}
            <ActionButton
              variant="destructive"
              icon={<ShieldAlertIcon aria-hidden />}
              onAction={() => askRotate("immediate")}
            >
              Emergency rotation
            </ActionButton>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {keys.map((k) => (
            <div
              key={k.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    look={k.role === "active" ? ROLE.active : ROLE.retiring}
                  />
                  <Tag mono>{k.serial.slice(0, 16)}</Tag>
                </div>
                <div className="flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-mono">{k.fingerprint}</span>
                  <CopyButton value={k.fingerprint} label="CA fingerprint" />
                </div>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <div>
                  Expires <Time iso={k.not_after} mode="day" />
                </div>
                <div>
                  Created <Time iso={k.created_at} mode="ago" />
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={rotateMode !== null}
        onOpenChange={(open) => {
          if (!open) setRotateMode(null);
        }}
        destructive={rotateMode === "immediate" || rotateMode === "finish"}
        typeToConfirm={
          rotateMode === "immediate" || losers.names.length > 0
            ? domain || "rotate"
            : undefined
        }
        title={
          rotateMode === "grace"
            ? "Start Root CA rotation?"
            : rotateMode === "finish"
              ? "Finish Root CA rotation?"
              : "Emergency Root CA rotation"
        }
        description={
          rotateMode === "grace" ? (
            "A new Root CA signs certificates from now on. The old one keeps working until you finish the rotation, so there is time to give everyone a new certificate."
          ) : (
            <LockoutNote
              reasons={
                losers.self && operator?.method === "mtls"
                  ? [
                      rotateMode === "finish"
                        ? "You signed in with a certificate of the old Root CA. Rotate your own certificate first."
                        : "You signed in with a certificate, and it stops working too.",
                    ]
                  : rotateMode === "immediate" && operator?.method === "sso"
                    ? ["Your own session ends with the others."]
                    : []
              }
              title={
                rotateMode === "immediate" && operator?.method === "sso"
                  ? "This signs you out"
                  : undefined
              }
              undo={operator?.method === "mtls"}
            >
              {rotateMode === "finish"
                ? "The old Root CA is removed for good. "
                : "The Root CA is replaced at once, and everyone signed in through the SSO portal is signed out. "}
              {losers.names.length > 0
                ? `${plural(losers.names.length, "certificate")} ${losers.names.length === 1 ? "stops" : "stop"} working: ${nameLosers(losers)}.`
                : "Nobody loses a certificate."}
            </LockoutNote>
          )
        }
        action={
          rotateMode === "grace"
            ? "Start rotation"
            : rotateMode === "finish"
              ? "Finish rotation"
              : "Replace the Root CA"
        }
        onConfirm={confirmRotate}
      />
    </>
  );
}
