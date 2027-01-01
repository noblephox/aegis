"use client";

import { useEffect, useState } from "react";
import {
  FileTextIcon,
  GlobeLockIcon,
  HourglassIcon,
  PowerIcon,
  SaveIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { EnvDialog } from "@/app/(panel)/_components/project-env";
import { LockoutNote } from "@/app/(panel)/_components/lockout-note";
import { ActionButton } from "@/components/kit/action-button";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { FieldRow } from "@/components/kit/form-layout";
import { StatusBadge, defineStatuses } from "@/components/kit/status-badge";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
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
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { usePoll } from "@/hooks/use-poll";
import { OLDER_SERVER, aegisApi, type SSOConfig } from "@/lib/aegis-api";
import { ApiError } from "@/lib/api";
import { formatLifetime, parseLifetime } from "@/lib/lifetime";
import type { AuthMethod } from "@/lib/lockout";
import { isDomain } from "@/lib/project-check";
import {
  isConflict,
  plainReason,
  plainSaveReason,
  plainThrow,
} from "@/lib/plain-error";
import { typedSince } from "@/lib/typed-since";

const STATE = defineStatuses({
  off: { tone: "neutral", label: "Off" },
  waiting: { tone: "warn", label: "Waiting" },
  active: { tone: "ok", label: "Active" },
  silent: { tone: "danger", label: "Not answering" },
});

/** Gets the portal, writes its .env and starts it, also once more. */
const START = "sudo aegis modules install sso";

type Values = { host: string; lifetime: string; port: string };
type Errors = Partial<Record<keyof Values, string>>;

export const SSO_LABELS: Record<keyof Values, string> = {
  host: "Portal hostname",
  lifetime: "Session lifetime",
  port: "Portal port",
};

function valuesOf(sso: SSOConfig, domain: string): Values {
  return {
    host: sso.host || (domain ? `auth.${domain}` : ""),
    lifetime: formatLifetime(sso.session_ttl_sec || 604_800),
    port: String(sso.portal_port || 3200),
  };
}

function check(values: Values): Errors {
  const errors: Errors = {};
  if (!isDomain(values.host.trim().toLowerCase()))
    errors.host = "Enter a name like auth.example.com";
  if (parseLifetime(values.lifetime) === null)
    errors.lifetime = "Between 5m and 90d, like 90m, 12h or 7d";
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port.trim()) || port < 1 || port > 65535)
    errors.port = "A number from 1 to 65535";
  return errors;
}

/** Asks for the state: is it running yet, does it still? */
function WatchPortal({
  every,
  onState,
  onSignedOut,
}: {
  every: number;
  onState: (sso: SSOConfig) => void;
  /** The portal took over from the password this operator came in with. */
  onSignedOut: () => void;
}) {
  const { data } = usePoll(
    (signal) =>
      aegisApi.ssoGet({ signal }).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) onSignedOut();
        throw err;
      }),
    // What the page shows is new; only a portal that starts is asked at once.
    { every, delayFirst: every > 4000 },
  );
  useEffect(() => {
    if (data) onState(data);
    // Only a new answer counts, not a new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  return null;
}

export function SettingsSSOCard({
  domain,
  initial,
  method,
  onEdits,
}: {
  domain: string;
  initial: SSOConfig;
  /** How the operator signed in. */
  method: AuthMethod | null;
  /** Names of the fields with unsaved text. */
  onEdits: (labels: string[]) => void;
}) {
  const [sso, setSSO] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setSSO(initial);
  }
  // Only what was typed; every other field follows the server.
  const [typed, setTyped] = useState<Partial<Values>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  // They stay while the popup closes.
  const [env, setEnv] = useState<string[] | null>(null);
  const [envOpen, setEnvOpen] = useState(false);
  // It was moved: the portal has to be told.
  const [restart, setRestart] = useState(false);
  const [offOpen, setOffOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [nowOpen, setNowOpen] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  /** In use, but nothing runs there. */
  const silent = sso.state === "active" && Boolean(sso.reason);
  const stored = valuesOf(sso, domain);
  const values = { ...stored, ...typed };
  const edited = (Object.keys(SSO_LABELS) as (keyof Values)[]).filter(
    (key) => values[key].trim() !== stored[key],
  );
  const editedKey = edited.join();
  useEffect(() => {
    onEdits(edited.map((key) => SSO_LABELS[key]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editedKey]);

  const moves =
    sso.state === "active" &&
    (edited.includes("host") || edited.includes("port"));

  /** Shows what the server has now. */
  async function look() {
    try {
      const now = await aegisApi.ssoGet();
      setSSO(now);
      return now;
    } catch {
      return null;
    }
  }

  async function save() {
    const was = sso.state;
    const sent = values;
    const updated = await aegisApi.ssoSet({
      ...(was === "off" || edited.includes("host")
        ? { host: values.host.trim() }
        : {}),
      ...(was === "off" || edited.includes("lifetime")
        ? { session_ttl_sec: parseLifetime(values.lifetime) ?? undefined }
        : {}),
      ...(was === "off" || edited.includes("port")
        ? { portal_port: Number(values.port) }
        : {}),
    });
    setSSO(updated);
    setTyped((now) => typedSince(now, sent));
    setFailure(null);
    if (moves) setRestart(true);
    toast.add({
      type: "success",
      title:
        was === "off"
          ? "SSO portal set up. Now run its command on the server"
          : "Saved the SSO portal settings",
    });
  }

  async function submit() {
    const found = check(values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    // It would take what is left out for "back to the default".
    if (sso.older) {
      setFailure(`${OLDER_SERVER}.`);
      return;
    }
    setFailure(null);
    // Setting up and moving start from what this page shows: is that still so?
    if (
      sso.state === "off" ||
      edited.includes("host") ||
      edited.includes("port")
    ) {
      const now = await look();
      if (
        now &&
        (now.state !== sso.state ||
          now.host !== sso.host ||
          now.portal_port !== sso.portal_port)
      ) {
        setFailure(
          "The portal was changed meanwhile, so nothing was saved. You see it as it is now, with what you typed. Check it, then try again.",
        );
        return;
      }
    }
    if (moves) {
      setMoveOpen(true);
      return;
    }
    try {
      await save();
    } catch (err) {
      setFailure(plainSaveReason(err));
      if (isConflict(err)) void look();
    }
  }

  async function showEnv() {
    if (sso.older) {
      setFailure(
        "Aegis on this server is older than this panel and cannot show it here. On the server, look at /opt/aegis-sso/.env.",
      );
      return;
    }
    try {
      const { env: lines, ...now } = await aegisApi.ssoGetEnv();
      setSSO(now);
      setEnv(lines ?? null);
      setEnvOpen(Boolean(lines));
      if (!lines)
        toast.add({ type: "info", title: "The portal is turned off now" });
    } catch (err) {
      toast.add({ type: "error", title: plainReason(err) });
    }
  }

  const input = (key: keyof Values, id: string) => ({
    id,
    value: values[key],
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": `${id}-note`,
    autoComplete: "off",
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setTyped((t) => ({ ...t, [key]: e.target.value }));
      setErrors((x) => ({ ...x, [key]: undefined }));
      setFailure(null);
    },
  });
  const note = (key: keyof Values, id: string, text?: string) =>
    errors[key] ? (
      <FieldError id={`${id}-note`}>{errors[key]}</FieldError>
    ) : text ? (
      <FieldDescription id={`${id}-note`}>{text}</FieldDescription>
    ) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2">
          <GlobeLockIcon className="size-4" aria-hidden />
          SSO portal
          <StatusBadge
            look={
              signedOut
                ? STATE.active
                : silent
                  ? STATE.silent
                  : STATE[sso.state]
            }
          />
        </CardTitle>
        <CardDescription>
          Optional. A sign-in page of its own: one sign-in counts for every SSO
          project. Without it, the browser asks for the password.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <form
          method="dialog"
          noValidate
          className="grid min-w-0 grid-cols-1 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (sso.state === "off" || edited.length > 0) void submit();
          }}
        >
          <Field data-invalid={errors.host ? true : undefined}>
            <FieldLabel htmlFor="sso-host">{SSO_LABELS.host}</FieldLabel>
            <Input {...input("host", "sso-host")} />
            {note("host", "sso-host")}
          </Field>
          <FieldRow>
            <Field data-invalid={errors.lifetime ? true : undefined}>
              <FieldLabel htmlFor="sso-ttl">{SSO_LABELS.lifetime}</FieldLabel>
              <Input {...input("lifetime", "sso-ttl")} />
              {note("lifetime", "sso-ttl", "Like 90m, 12h or 7d. Default: 7d.")}
            </Field>
            <Field data-invalid={errors.port ? true : undefined}>
              <FieldLabel htmlFor="sso-port">{SSO_LABELS.port}</FieldLabel>
              <Input {...input("port", "sso-port")} inputMode="numeric" />
              {note("port", "sso-port", "On 127.0.0.1. Default: 3200.")}
            </Field>
          </FieldRow>
          {failure ? <FieldError>{failure}</FieldError> : null}

          {signedOut ? (
            <Alert variant="info">
              <GlobeLockIcon aria-hidden />
              <AlertTitle>The portal is running</AlertTitle>
              <AlertDescription>
                The password prompt is no longer used, so sign in there to go
                on.
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => window.location.reload()}
                >
                  Sign in
                </Button>
              </AlertAction>
            </Alert>
          ) : silent ? (
            <Alert variant="destructive">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>The portal does not answer</AlertTitle>
              <AlertDescription>
                {sso.reason} Nobody can sign in with SSO until it runs.
              </AlertDescription>
            </Alert>
          ) : sso.state === "waiting" ? (
            <Alert variant="info">
              <HourglassIcon aria-hidden />
              <AlertTitle>Waiting for the portal</AlertTitle>
              <AlertDescription>
                {sso.reason ? `${sso.reason} ` : null}
                Until it runs, people keep the browser&apos;s password prompt.
                Then Aegis switches to the portal by itself.
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Enter sends a form with several fields only when it has a submit button. */}
          <button type="submit" hidden />

          {!signedOut &&
          (sso.state === "waiting" ||
            silent ||
            (restart && sso.state !== "off")) ? (
            <CodeBlock size="sm">
              <CodeBlockHeader>
                <CodeBlockTitle>Run this on the server</CodeBlockTitle>
                <CodeBlockCopyButton
                  className="ml-auto"
                  value={START}
                  label="start command"
                />
              </CodeBlockHeader>
              <CodeBlockContent>{START}</CodeBlockContent>
            </CodeBlock>
          ) : null}
        </form>
      </CardContent>
      <CardFooter className="mt-auto flex-wrap justify-end gap-2">
        {sso.state === "off" ? (
          <ActionButton onAction={submit}>Set up SSO portal</ActionButton>
        ) : (
          <>
            {signedOut ? null : (
              <Button variant="outline" onClick={() => setOffOpen(true)}>
                <PowerIcon aria-hidden />
                Turn off
              </Button>
            )}
            <ActionButton
              variant="outline"
              icon={<FileTextIcon aria-hidden />}
              onAction={showEnv}
            >
              Show .env
            </ActionButton>
            {sso.state === "waiting" && !signedOut ? (
              <Button variant="outline" onClick={() => setNowOpen(true)}>
                Switch now
              </Button>
            ) : null}
            <ActionButton
              icon={<SaveIcon aria-hidden />}
              onAction={submit}
              disabled={edited.length === 0}
            >
              Save
            </ActionButton>
          </>
        )}
      </CardFooter>

      {sso.state !== "off" && !sso.older && !signedOut ? (
        <WatchPortal
          every={sso.state === "waiting" ? 4000 : 15_000}
          onSignedOut={() => setSignedOut(true)}
          key={`${sso.host}:${sso.portal_port}`}
          onState={(next) => {
            setSSO(next);
            if (sso.state === "waiting" && next.state === "active") {
              toast.add({
                type: "success",
                title: `SSO portal is running at ${next.host}`,
              });
            }
          }}
        />
      ) : null}

      <EnvDialog
        open={envOpen}
        onOpenChange={setEnvOpen}
        title=".env of the SSO portal"
        description="It is in /opt/aegis-sso/.env on the server."
        lines={env ?? []}
        load={async () => env ?? []}
      />

      <ConfirmDialog
        open={moveOpen}
        onOpenChange={setMoveOpen}
        title="Move the SSO portal?"
        description={
          <LockoutNote
            title="This may lock you out of the panel"
            reasons={
              method === "sso"
                ? ["You signed in through the portal yourself."]
                : []
            }
          >
            People are sent to {values.host.trim()}, port {values.port.trim()},
            right away. Nobody can sign in with SSO until the portal runs there.
          </LockoutNote>
        }
        action="Move the portal"
        onConfirm={async () => {
          try {
            await save();
          } catch (err) {
            throw plainThrow(err);
          }
        }}
      />
      <ConfirmDialog
        open={nowOpen}
        onOpenChange={setNowOpen}
        title="Switch to the portal without waiting?"
        description={
          <LockoutNote
            title="This may lock you out of the panel"
            reasons={
              method === "basic" || method === "sso"
                ? ["You signed in with your SSO password yourself."]
                : []
            }
          >
            Only for a portal of your own that does not answer Aegis. SSO
            projects send people to {sso.host} right away, and nobody can sign
            in with SSO if it does not run.
          </LockoutNote>
        }
        action="Switch now"
        onConfirm={async () => {
          try {
            setSSO(await aegisApi.ssoSet({ activate: true }));
          } catch (err) {
            if (isConflict(err)) void look();
            throw plainThrow(err);
          }
          toast.add({ type: "success", title: "SSO projects use the portal" });
        }}
      />
      <ConfirmDialog
        open={offOpen}
        onOpenChange={setOffOpen}
        title="Turn off the SSO portal?"
        description={
          sso.state === "waiting"
            ? "Aegis stops waiting for it. People keep the browser's password prompt."
            : `Everyone signed in through it is signed out${method === "sso" ? ", you too" : ""}. SSO projects then use the browser's password prompt, with the same passwords. Stop the portal's container afterwards.`
        }
        action="Turn off"
        onConfirm={async () => {
          try {
            setSSO(await aegisApi.ssoDisable());
          } catch (err) {
            throw plainThrow(err);
          }
          if (sso.state === "active" && method === "sso") {
            // This page has lost its session: on to the password prompt.
            window.location.reload();
            return;
          }
          setEnv(null);
          toast.add({ type: "success", title: "Turned off the SSO portal" });
        }}
      />
    </Card>
  );
}
