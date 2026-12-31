"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  PlusIcon,
  RotateCwIcon,
  ShuffleIcon,
} from "lucide-react";

import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import {
  OneTimeSecret,
  secretReveal,
  useSecretGuard,
} from "@/app/(panel)/_components/one-time-secret";
import { isUnknownOutcome, plainReason, plainThrow } from "@/lib/plain-error";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { DialogError, focusFirstError } from "@/components/kit/form-errors";
import { NumberField } from "@/components/kit/number-field";
import { Button } from "@/components/ui/button";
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
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { toast } from "@/components/ui/toast";
import { Switch } from "@/components/ui/switch";
import {
  aegisApi,
  type AegisUser,
  type IssuedMTLSResponse,
  type IssuedTokenResponse,
} from "@/lib/aegis-api";
import { nextStep, userLockout, type OperatorContext } from "@/lib/lockout";
import { randomPassword } from "@/lib/random-password";

export type CredentialKind = "mtls" | "token" | "sso";

type Shared = {
  user: AegisUser;
  operator: OperatorContext | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The user as the server has them after it worked. */
  onIssued: (user: AegisUser) => void;
  /** It was refused, or nobody knows: the page looks again. */
  onFailed: () => void;
};

/** What is shown once, and which parts of it somebody has taken. */
type Reveal = {
  title: string;
  line: string;
  missing: string;
  leave: string;
  kept: boolean;
  firstId: string;
  body: React.ReactNode;
};

function CredentialDialog<T>({
  user,
  operator,
  open,
  onOpenChange,
  onFailed,
  kind,
  replaces,
  title,
  description,
  action,
  children,
  known,
  done,
  check,
  issue,
  reveal,
  onClosed,
}: Omit<Shared, "onIssued"> & {
  kind: CredentialKind;
  /** There is one already, and it stops working. */
  replaces: boolean;
  title: string;
  description: string;
  action: string;
  /** The fields; `wrong` while `check` finds something after a try. */
  children: React.ReactNode | ((wrong: boolean) => React.ReactNode);
  /** Nothing has to be shown: whoever typed it knows it. */
  known?: boolean;
  /** Said then, once it worked. */
  done?: string;
  /** What is wrong with the form, if anything. */
  check?: () => string | null;
  issue: () => Promise<T>;
  reveal: (
    issued: T,
    taken: ReadonlySet<string>,
    take: (part: string) => void,
  ) => Reveal;
  /** The dialog is gone: forget the fields. */
  onClosed: () => void;
}) {
  const [issued, setIssued] = useState<{ value: T } | null>(null);
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const wrong = tried ? (check?.() ?? null) : null;
  const [stuck, setStuck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const running = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  const reasons = replaces
    ? userLockout(operator, user.username, { kind: "replace", method: kind })
    : [];
  const own = reasons.length > 0;
  const next = own ? nextStep(kind) : null;

  const view = issued
    ? reveal(issued.value, taken, (part) =>
        setTaken((prev) => new Set(prev).add(part)),
      )
    : null;
  const guard = useSecretGuard({
    open,
    onOpenChange,
    busy,
    held: view !== null && !view.kept,
    firstId: view?.firstId,
  });

  useEffect(() => {
    if (error && !confirming) focusFirstError(form.current);
  }, [error, confirming]);

  async function run() {
    if (running.current || stuck) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      const value = await issue();
      if (known) {
        toast.add({ type: "success", title: done, description: next });
        onOpenChange(false);
      } else setIssued({ value });
    } catch (err) {
      setError(plainReason(err));
      setStuck(isUnknownOutcome(err));
      onFailed();
      throw plainThrow(err);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function submit() {
    setError(null);
    setTried(true);
    if (check?.()) {
      form.current?.querySelector("input")?.focus();
      return;
    }
    if (own) setConfirming(true);
    else void run().catch(() => {});
  }

  return (
    <Dialog
      open={open}
      onOpenChange={guard.onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        setIssued(null);
        setTaken(new Set());
        setError(null);
        setTried(false);
        setStuck(false);
        onClosed();
      }}
    >
      <DialogContent>
        {view ? (
          secretReveal({
            guard,
            kept: view.kept,
            title: view.title,
            line: next ? `${view.line} ${next}` : view.line,
            missing: view.missing,
            leave: view.leave,
            children: view.body,
          })
        ) : (
          <form
            ref={form}
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <DialogError message={wrong ?? error} />
              {typeof children === "function"
                ? children(wrong !== null)
                : children}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <ActionButton
                type="submit"
                icon={
                  replaces ? (
                    <RotateCwIcon aria-hidden />
                  ) : (
                    <PlusIcon aria-hidden />
                  )
                }
                busy={busy}
                disabled={stuck}
              >
                {action}
              </ActionButton>
            </DialogFooter>
          </form>
        )}
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`${title}?`}
          description={
            <LockoutNote
              reasons={reasons}
              next={next}
              title={
                kind === "sso" ? "This signs you out of the panel" : undefined
              }
              undo={kind !== "sso"}
            >
              {description}
            </LockoutNote>
          }
          typeToConfirm={user.username}
          action={action}
          onConfirm={run}
          returnFocus={() =>
            view ? document.getElementById(view.firstId) : null
          }
        />
      </DialogContent>
    </Dialog>
  );
}

function download(filename: string, bytes: Uint8Array, mime: string) {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: mime }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const fromBase64 = (b64: string) =>
  Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const fromText = (text: string) => new TextEncoder().encode(text);

/** In whole days, how long something was made to last. */
function lifetime(
  from: string | undefined,
  to: string | null | undefined,
  otherwise: number,
) {
  if (!from || !to) return otherwise;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  return Math.min(3650, Math.max(1, days));
}

const PEM = "application/x-pem-file";

export function CertificateDialog({ onIssued, ...shared }: Shared) {
  const { user } = shared;
  // Untouched, it is as long as the one before.
  const [typed, setDays] = useState<number | null>();
  const days =
    typed === undefined
      ? lifetime(user.mtls?.issued_at, user.mtls?.not_after, 90)
      : typed;
  const [passwordless, setPasswordless] = useState(false);
  const rotate = Boolean(user.mtls);

  return (
    <CredentialDialog<IssuedMTLSResponse>
      {...shared}
      kind="mtls"
      replaces={rotate}
      title={rotate ? "Rotate mTLS certificate" : "Issue mTLS certificate"}
      description={
        rotate
          ? `${user.username}'s current certificate stops working at once.`
          : `A client certificate for ${user.username}, signed by this server.`
      }
      action={rotate ? "Rotate certificate" : "Issue certificate"}
      check={() => (days ? null : "Enter how many days it is valid.")}
      issue={async () => {
        const opts = { days: Math.round(days ?? 90), passwordless };
        const res = rotate
          ? await aegisApi.userMTLSRotate(user.username, opts)
          : await aegisApi.userMTLSIssue(user.username, opts);
        onIssued(res.user);
        return res;
      }}
      onClosed={() => {
        setDays(undefined);
        setPasswordless(false);
      }}
      reveal={(cert, taken, take) => {
        const secret = Boolean(cert.p12_password);
        const files = [
          {
            part: "p12",
            label: `${user.username}.p12`,
            save: () =>
              download(
                `${user.username}.p12`,
                fromBase64(cert.p12_base64),
                "application/x-pkcs12",
              ),
          },
          {
            part: "crt",
            label: ".crt",
            save: () =>
              download(`${user.username}.crt`, fromText(cert.cert_pem), PEM),
          },
          {
            part: "key",
            label: ".key",
            save: () =>
              download(`${user.username}.key`, fromText(cert.key_pem), PEM),
          },
          {
            part: "ca",
            label: "ca.pem",
            save: () => download("ca.pem", fromText(cert.ca_pem), PEM),
          },
        ];
        return {
          title: "Certificate ready",
          line: secret
            ? "Download the .p12 and copy its password now. They are not shown again."
            : "Download it now. It is not shown again.",
          missing: secret
            ? "Not saved yet. Download the .p12 and copy its password first."
            : "Not saved yet. Download the .p12 first.",
          leave: taken.has("p12")
            ? "Close without copying"
            : "Close without downloading",
          // A .p12 is of no use without its password; the .crt needs its .key.
          kept:
            (taken.has("p12") && (!secret || taken.has("password"))) ||
            (taken.has("crt") && taken.has("key")),
          firstId: secret ? "issued-p12-pass" : "issued-file-p12",
          body: (
            <>
              {secret ? (
                <Field>
                  <FieldLabel htmlFor="issued-p12-pass">
                    P12 import password
                  </FieldLabel>
                  <OneTimeSecret
                    id="issued-p12-pass"
                    value={cert.p12_password}
                    label="P12 import password"
                    onKept={() => take("password")}
                  />
                </Field>
              ) : null}
              <Field>
                <FieldLabel id="issued-files">Download files</FieldLabel>
                <div
                  role="group"
                  aria-labelledby="issued-files"
                  className="flex min-w-0 flex-wrap gap-2"
                >
                  {files.map(({ part, label, save }) => (
                    <Button
                      key={part}
                      id={`issued-file-${part}`}
                      variant="outline"
                      className="max-w-full"
                      onClick={() => {
                        save();
                        take(part);
                      }}
                    >
                      {taken.has(part) ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <DownloadIcon aria-hidden />
                      )}
                      <span className="truncate">{label}</span>
                    </Button>
                  ))}
                </div>
              </Field>
            </>
          ),
        };
      }}
    >
      <Field>
        <FieldLabel htmlFor="dlg-mtls-days">Validity</FieldLabel>
        <NumberField
          id="dlg-mtls-days"
          value={days}
          onValueChange={setDays}
          min={1}
          max={3650}
          step={1}
          unit="days"
        />
      </Field>
      <Field orientation="horizontal">
        <Switch
          id="dlg-mtls-pwless"
          checked={passwordless}
          onCheckedChange={setPasswordless}
        />
        <FieldContent>
          <FieldLabel htmlFor="dlg-mtls-pwless">Passwordless .p12</FieldLabel>
          <FieldDescription>
            Anyone who has the file can use the certificate.
          </FieldDescription>
        </FieldContent>
      </Field>
    </CredentialDialog>
  );
}

export function TokenDialog({ onIssued, ...shared }: Shared) {
  const { user } = shared;
  const [custom, setCustom] = useState("");
  // Untouched, it lasts as long as the one before.
  const [typed, setDays] = useState<number | null>();
  const days =
    typed === undefined
      ? lifetime(
          user.token?.issued_at,
          user.token?.expires_at,
          user.token ? 0 : 90,
        )
      : typed;
  const rotate = Boolean(user.token);

  return (
    <CredentialDialog<IssuedTokenResponse>
      {...shared}
      kind="token"
      replaces={rotate}
      title={rotate ? "Rotate API token" : "Issue API token"}
      description={
        rotate
          ? `${user.username}'s current token stops working at once.`
          : `A token for ${user.username}, sent as Bearer, Aegis-Token or Basic auth.`
      }
      action={rotate ? "Rotate token" : "Issue token"}
      check={() =>
        days === null
          ? "Enter after how many days it expires, or 0 for never."
          : null
      }
      issue={async () => {
        const expires = Math.round(days ?? 0);
        const opts = {
          custom_token: custom.trim() || undefined,
          expires_days: expires, // 0 is never; left out, a new one lasts as long as before
        };
        const res = rotate
          ? await aegisApi.userTokenRotate(user.username, opts)
          : await aegisApi.userTokenIssue(user.username, opts);
        onIssued(res.user);
        return res;
      }}
      onClosed={() => {
        setCustom("");
        setDays(undefined);
      }}
      reveal={(issued, taken, take) => ({
        title: "API token ready",
        line: "Copy it now. It is not shown again.",
        missing: "Not copied yet. Copy the token first.",
        leave: "Close without copying",
        kept: taken.has("token"),
        firstId: "issued-api-token",
        body: (
          <Field>
            <FieldLabel htmlFor="issued-api-token">API token</FieldLabel>
            <OneTimeSecret
              id="issued-api-token"
              value={issued.token}
              label="API token"
              onKept={() => take("token")}
            />
          </Field>
        ),
      })}
    >
      <Field>
        <FieldLabel htmlFor="dlg-tok-custom" optional>
          Custom token
        </FieldLabel>
        <Input
          id="dlg-tok-custom"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder="Leave blank to auto-generate"
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
        />
        <FieldDescription>24 to 256 characters.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="dlg-tok-exp">Expires after</FieldLabel>
        <NumberField
          id="dlg-tok-exp"
          value={days}
          onValueChange={setDays}
          min={0}
          max={3650}
          step={1}
          unit="days"
        />
        <FieldDescription>0 means it never expires.</FieldDescription>
      </Field>
    </CredentialDialog>
  );
}

export function PasswordDialog({ onIssued, ...shared }: Shared) {
  const { user } = shared;
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [generated, setGenerated] = useState(false);
  const change = Boolean(user.sso);

  return (
    <CredentialDialog<string>
      {...shared}
      kind="sso"
      replaces={change}
      title={change ? "Change SSO password" : "Set SSO password"}
      description={
        change
          ? `The old password stops working and ${user.username} is signed out everywhere.`
          : `One password for every SSO app ${user.username} may open.`
      }
      action={change ? "Change password" : "Set password"}
      known={!generated}
      done={`Saved the SSO password of ${user.username}`}
      check={() =>
        [...password].length < 8
          ? "The password needs at least 8 characters."
          : null
      }
      issue={async () => {
        const res = await aegisApi.userSSOSetPassword(user.username, password);
        onIssued(res.user);
        return password;
      }}
      onClosed={() => {
        setPassword("");
        setShown(false);
        setGenerated(false);
      }}
      reveal={(value, taken, take) => ({
        title: "SSO password saved",
        line: "Copy it now. It is not shown again.",
        missing: "Not copied yet. Copy the password first.",
        leave: "Close without copying",
        kept: taken.has("password"),
        firstId: "issued-sso-pass",
        body: (
          <Field>
            <FieldLabel htmlFor="issued-sso-pass">SSO password</FieldLabel>
            <OneTimeSecret
              id="issued-sso-pass"
              value={value}
              label="SSO password"
              onKept={() => take("password")}
            />
          </Field>
        ),
      })}
    >
      {(wrong) => (
        <Field data-invalid={wrong || undefined}>
          <FieldLabel htmlFor="dlg-sso-pw">Password</FieldLabel>
          <div className="flex items-center gap-2">
            <InputGroup className="flex-1">
              <InputGroupInput
                id="dlg-sso-pw"
                aria-invalid={wrong || undefined}
                type={shown ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setGenerated(false);
                }}
                autoComplete="new-password"
                className={shown ? "font-mono text-xs" : undefined}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label={shown ? "Hide password" : "Show password"}
                  onClick={() => setShown((v) => !v)}
                >
                  {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPassword(randomPassword());
                setGenerated(true);
                setShown(true);
              }}
            >
              <ShuffleIcon aria-hidden />
              Generate
            </Button>
          </div>
          <FieldDescription>At least 8 characters.</FieldDescription>
        </Field>
      )}
    </CredentialDialog>
  );
}
