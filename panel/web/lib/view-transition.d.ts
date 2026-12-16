// React 19.3 exports <ViewTransition> (Next's App Router runs navigations as
// transitions, so it animates them with no config), but @types/react declares
// it only in react/experimental. Just the props the kit and panels use.
import "react"

declare module "react" {
  export const ViewTransition: ExoticComponent<{
    children?: ReactNode
    default?: string
    enter?: string
    exit?: string
    update?: string
    share?: string
    name?: string
  }>
}
