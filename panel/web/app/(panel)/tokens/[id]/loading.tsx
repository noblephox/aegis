import { FormSkeleton } from "@/components/kit/form-layout"
import { PageSkeleton } from "@/components/kit/states"

export default function EditTokenLoading() {
  return (
    <PageSkeleton variant="form" back>
      <FormSkeleton left={["h-80"]} right={["h-64"]} />
    </PageSkeleton>
  )
}
