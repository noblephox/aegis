import { FormSkeleton } from "@/components/kit/form-layout"
import { PageSkeleton } from "@/components/kit/states"

export default function EditProjectLoading() {
  return (
    <PageSkeleton variant="form" back>
      <FormSkeleton left={["h-96", "h-56"]} right={["h-96"]} />
    </PageSkeleton>
  )
}
