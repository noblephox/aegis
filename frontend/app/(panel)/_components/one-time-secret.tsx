"use client";

import { useEffect, useRef } from "react";

import { useCloseGuard } from "@/components/kit/leave-guard";
import { SecretField } from "@/components/kit/secret-field";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * A secret the server shows once (a token, a certificate bundle, a password).
 * The dialog that shows it stays: Escape, a click outside, Back and a reload
 * do not take it away until it was copied or downloaded, or the person
 * presses "Close without copying".
 *
 *   const guard = useSecretGuard({ open, onOpenChange, busy, held: shown && !kept })
 *   <Dialog open={open} onOpenChange={guard.onOpenChange}>
 *     <DialogContent>
 *       {secretReveal({ guard, kept, title, line, missing, leave, children:
 *         <OneTimeSecret id="..." label="..." value={token} onKept={...} /> })}
 *
 * The secret lives in the state of the dialog only: clear it once closed.
 */
export function useSecretGuard({
  open,
  onOpenChange,
  busy = false,
  held,
  firstId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The request that makes the secret is running. */
  busy?: boolean;
  /** A secret is shown and nobody has kept it yet. */
  held: boolean;
  /** Has the focus first, once the secret is there. */
  firstId?: string;
}) {
  const guard = useCloseGuard({ open, onOpenChange, dirty: busy || held });
  useEffect(() => {
    if (held && firstId)
      document.getElementById(firstId)?.focus({ preventScroll: true });
  }, [held, firstId]);
  return {
    /** Something tried to close it. */
    asking: held && guard.asking,
    onOpenChange: (next: boolean) => {
      if (!next && busy) return;
      guard.onOpenChange(next);
    },
    close: () => {
      guard.cancel();
      onOpenChange(false);
    },
  };
}

export type SecretGuard = ReturnType<typeof useSecretGuard>;

/**
 * The inside of the dialog while the secret is shown. Called, not mounted:
 * DialogContent lays itself out by the DialogBody it finds in its children.
 */
export function secretReveal({
  guard,
  kept,
  title,
  line,
  missing,
  leave,
  copy,
  children,
}: {
  guard: SecretGuard;
  kept: boolean;
  title: string;
  /** What to do with it, in one line. */
  line: string;
  /** Takes the place of `line` when it was about to be closed too early. */
  missing: string;
  /** The way out without it: the secret is already in force. */
  leave: string;
  /** Its button to copy, where the text has none of its own. */
  copy?: React.ReactNode;
  children: React.ReactNode;
}) {
  const warn = guard.asking && !kept;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription
          role="status"
          className={warn ? "text-danger-fg" : undefined}
        >
          {warn ? missing : line}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>{children}</DialogBody>
      <DialogFooter>
        <Button
          variant={kept && !copy ? "default" : "outline"}
          onClick={guard.close}
        >
          {kept ? "Done" : leave}
        </Button>
        {copy}
      </DialogFooter>
    </>
  );
}

/** A command shown once, all of it: too long for a field of one line. One click
 *  takes the whole of it; `secretReveal` has the button that copies it. */
export function OneTimeCommand({
  value,
  onKept,
}: {
  value: string;
  onKept: () => void;
}) {
  return (
    <CodeBlock>
      <CodeBlockContent
        wrap
        aria-label="Command"
        className="break-all select-all"
        onCopy={onKept}
      >
        {value}
      </CodeBlockContent>
    </CodeBlock>
  );
}

/** The kit's secret field that also says when the secret was copied. */
export function OneTimeSecret({
  id,
  label,
  value,
  onKept,
}: {
  id: string;
  label: string;
  value: string;
  onKept: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const kept = useRef(onKept);
  useEffect(() => {
    kept.current = onKept;
  });
  useEffect(() => {
    const field = box.current;
    if (!field) return;
    // The kit's copy button has no callback: it only says "Copied ..." (to
    // screen readers), and only when it worked. A second write of our own would
    // make Firefox refuse one of the two.
    const said = new MutationObserver(() => {
      if (field.textContent?.includes(`Copied ${label}`)) kept.current();
    });
    said.observe(field, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    const onCopy = (event: ClipboardEvent) => {
      const input = field.querySelector("input");
      if (!input || !event.clipboardData) return;
      const all =
        input.selectionStart === 0 && input.selectionEnd === input.value.length;
      // Hidden, the field holds dots: hand over the secret, not the dots.
      if (!all && input.value === value) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", value);
      kept.current();
    };
    field.addEventListener("copy", onCopy);
    return () => {
      said.disconnect();
      field.removeEventListener("copy", onCopy);
    };
  }, [value, label]);
  return (
    <div ref={box}>
      <SecretField id={id} value={value} label={label} />
    </div>
  );
}
