import type { Metadata } from "next"
import Link from "next/link"
import { CompassIcon } from "lucide-react"

import { EmptyState } from "@/components/kit/states"
import { Button } from "@/components/ui/button"

export const metadata: Metadata = {
  title: "Not found",
}

export default function NotFound() {
  return (
    <main className="grid min-h-svh place-items-center px-4">
      <EmptyState
        icon={CompassIcon}
        titleAs="h1"
        title="Nothing at this address"
        description="The page may have moved. The overview links to every section."
        action={
          <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
            Go to the overview
          </Button>
        }
        className="max-w-md"
      />
    </main>
  )
}
