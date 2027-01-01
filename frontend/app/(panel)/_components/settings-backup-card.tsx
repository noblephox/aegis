"use client";

import { useEffect, useState } from "react";
import { DownloadIcon, HardDriveDownloadIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { requestRaw } from "@/lib/api";
import { plainSaveReason } from "@/lib/plain-error";

export function SettingsBackupCard({
  onEdits,
}: {
  onEdits: (labels: string[]) => void;
}) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<{
    field: "pass" | "again" | "all";
    text: string;
  } | null>(null);

  const typed = pass !== "" || again !== "";
  useEffect(() => {
    onEdits(typed ? ["Backup passphrase"] : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  async function download() {
    if (pass.length < 8) {
      setError({ field: "pass", text: "At least 8 characters" });
      return;
    }
    if (pass !== again) {
      setError({ field: "again", text: "The passphrases are not the same" });
      return;
    }
    setError(null);
    try {
      const res = await requestRaw("/backup", {
        method: "POST",
        body: JSON.stringify({ passphrase: pass }),
      });
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename =
        /filename="([^"]+)"/.exec(disposition)?.[1] ?? "aegis-backup.enc";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setPass("");
      setAgain("");
      toast.add({ type: "success", title: `Downloaded ${filename}` });
    } catch (err) {
      setError({ field: "all", text: plainSaveReason(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2">
          <HardDriveDownloadIcon className="size-4" aria-hidden />
          Encrypted backup
        </CardTitle>
        <CardDescription>
          Holds everything: users, projects, passwords as hashes and the Root CA
          keys. It opens only with this passphrase, and a lost passphrase cannot
          be recovered. Restore it on the server with{" "}
          <code className="font-mono text-xs">sudo aegis restore</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <form
          method="dialog"
          noValidate
          className="grid min-w-0 grid-cols-1 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void download();
          }}
        >
          <Field data-invalid={error?.field === "pass" || undefined}>
            <FieldLabel htmlFor="bkp-pass">Backup passphrase</FieldLabel>
            <Input
              id="bkp-pass"
              type="password"
              autoComplete="new-password"
              aria-invalid={error?.field === "pass" || undefined}
              aria-describedby={
                error?.field === "pass" ? "bkp-pass-why" : undefined
              }
              value={pass}
              onChange={(e) => {
                setPass(e.target.value);
                setError(null);
              }}
              placeholder="At least 8 characters"
            />
            {error?.field === "pass" ? (
              <FieldError id="bkp-pass-why">{error.text}</FieldError>
            ) : null}
          </Field>
          <Field data-invalid={error?.field === "again" || undefined}>
            <FieldLabel htmlFor="bkp-confirm">Repeat passphrase</FieldLabel>
            <Input
              id="bkp-confirm"
              type="password"
              autoComplete="new-password"
              aria-invalid={error?.field === "again" || undefined}
              aria-describedby={
                error?.field === "again" ? "bkp-confirm-why" : undefined
              }
              value={again}
              onChange={(e) => {
                setAgain(e.target.value);
                setError(null);
              }}
            />
            {error?.field === "again" ? (
              <FieldError id="bkp-confirm-why">{error.text}</FieldError>
            ) : null}
          </Field>
          {error?.field === "all" ? (
            <FieldError>{error.text}</FieldError>
          ) : null}
          {/* Enter sends a form with two fields only when it has a submit button. */}
          <button type="submit" hidden />
        </form>
      </CardContent>
      <CardFooter className="mt-auto justify-end gap-2">
        <ActionButton icon={<DownloadIcon aria-hidden />} onAction={download}>
          Download backup
        </ActionButton>
      </CardFooter>
    </Card>
  );
}
