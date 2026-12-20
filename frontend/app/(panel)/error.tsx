"use client"

import { ErrorState } from "@/components/kit/states"
import { Button } from "@/components/ui/button"

export default function PanelError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <ErrorState
      title="Could not load Aegis data"
      message={error.message || "Check that the Aegis daemon is reachable."}
      action={
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
      }
    />
  )
}
