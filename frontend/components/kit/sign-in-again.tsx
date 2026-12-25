"use client"

import { useSignInAgain } from "@/components/kit/ashy-context"
import { Button } from "@/components/ui/button"
import { saysSessionEnded } from "@/lib/api"

/**
 * Beside "Your session has ended ...": opens the sign-in in a new tab, so the
 * form behind it keeps what was typed. The save bar and DialogError add it by
 * themselves; it draws nothing beside any other reason, or where the panel
 * knows of no sign-in (docs/AUTH.md §3).
 */
export function SignInAgain({
  reasons,
}: {
  reasons: readonly (string | null | undefined)[]
}) {
  const address = useSignInAgain()
  if (!reasons.some((text) => text && saysSessionEnded(text))) return null
  const href = address()
  if (!href) return null
  return (
    <Button
      variant="outline"
      nativeButton={false}
      render={<a href={href} target="_blank" rel="noopener noreferrer" />}
    >
      Sign in
    </Button>
  )
}
