import Link from "next/link"
import { CompassIcon } from "lucide-react"

import { EmptyState } from "@/components/kit/states"
import { Button } from "@/components/ui/button"

export default function PanelNotFound() {
  return (
    <EmptyState
      icon={CompassIcon}
      titleAs="h1"
      title="Nothing at this address"
      description="The requested resource does not exist or was deleted."
      action={
        <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
          Back to overview
        </Button>
      }
    />
  )
}
