import Link from "next/link"
import { SearchXIcon } from "lucide-react"

import { NotFoundCrumb } from "@/components/kit/crumbs"
import { EmptyState } from "@/components/kit/states"
import { Button } from "@/components/ui/button"

export default function PanelNotFound() {
  return (
    <>
      <NotFoundCrumb />
      <EmptyState
        icon={SearchXIcon}
        title="Page not found"
        titleAs="h1"
        description="The requested Aegis resource does not exist."
        action={
          <Button variant="outline" render={<Link href="/" />} nativeButton={false}>
            Back to overview
          </Button>
        }
      />
    </>
  )
}
