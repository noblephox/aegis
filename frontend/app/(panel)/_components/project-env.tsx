"use client";

import { useEffect, useRef, useState } from "react";
import { EyeIcon, FileTextIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { CopyButton } from "@/components/kit/copy-button";
import { DialogError } from "@/components/kit/form-errors";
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
import { aegisApi, type AegisProject } from "@/lib/aegis-api";
import { plainReason } from "@/lib/plain-error";

const masked = (line: string) =>
  line.replace(/^(\w*SECRET\w*=).*$/, "$1••••••••••••");

/** The lines for an app's .env, the secret only when it is asked for. */
export function EnvDialog({
  open,
  onOpenChange: setOpen,
  title,
  description,
  lines: known,
  load,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  /** The lines; what a secret is stays hidden. */
  lines: string[];
  /** The same with the secret. */
  load: () => Promise<string[]>;
}) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copy = useRef<HTMLDivElement>(null);

  // The button that was pressed is gone.
  useEffect(() => {
    if (lines) copy.current?.querySelector("button")?.focus();
  }, [lines]);

  async function reveal() {
    setError(null);
    try {
      setLines(await load());
    } catch (err) {
      setError(plainReason(err));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(now) => {
        if (now) return;
        setLines(null);
        setError(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <DialogError message={error} />
          <CodeBlock size="sm">
            <CodeBlockContent>
              {(lines ?? known.map(masked)).join("\n")}
            </CodeBlockContent>
          </CodeBlock>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Done
          </Button>
          {/* Only the lines with the secret are worth copying. */}
          {lines ? (
            <div ref={copy} className="contents">
              <CopyButton
                value={lines.join("\n")}
                label=".env"
                text="Copy"
                variant="default"
                className="min-w-32"
              />
            </div>
          ) : (
            <ActionButton
              className="min-w-32"
              icon={<EyeIcon aria-hidden />}
              onAction={reveal}
            >
              Show secret
            </ActionButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectEnv({ project }: { project: AegisProject }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FileTextIcon aria-hidden />
        Show .env
      </Button>
      <EnvDialog
        open={open}
        onOpenChange={setOpen}
        title={`.env of ${project.name}`}
        description="Put these lines in the app's .env."
        lines={project.env}
        load={async () =>
          (await aegisApi.projectGet(project.id, true)).project.env ?? []
        }
      />
    </>
  );
}
