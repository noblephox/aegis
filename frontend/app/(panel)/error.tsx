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
      error={error}
      reference={error.digest}
      action={
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
      }
    />
  )
}
