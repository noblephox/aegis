"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCwIcon } from "lucide-react";

import { ActionButton } from "@/components/kit/action-button";
import { ErrorState } from "@/components/kit/states";
import { useMinimumBusy } from "@/hooks/use-pending-phase";
import { MIN_ACTION_MS } from "@/lib/min-duration";

export default function PanelError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [retrying, startTransition] = useTransition();
  const busy = useMinimumBusy(retrying, MIN_ACTION_MS);
  return (
    <ErrorState
      title="Could not load this page"
      error={error}
      reference={error.digest}
      action={
        <ActionButton
          variant="outline"
          icon={<RefreshCwIcon aria-hidden />}
          busy={busy}
          minBusyMs={MIN_ACTION_MS}
          onAction={() => {
            // `reset` alone draws the same failed answer again.
            startTransition(() => {
              router.refresh();
              reset();
            });
          }}
        >
          Try again
        </ActionButton>
      }
    />
  );
}
