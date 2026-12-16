"use client"

import { startTransition } from "react"
import { useRouter } from "next/navigation"

import { ErrorState } from "@/components/kit/states"
import { describeError } from "@/lib/api"

export default function PanelError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const router = useRouter()
  return (
    <ErrorState
      title="Could not load panel view"
      message={describeError(error)}
      onRetry={() => {
        startTransition(() => {
          router.refresh()
          reset()
        })
      }}
    />
  )
}
