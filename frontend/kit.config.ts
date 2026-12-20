import { ShieldCheckIcon } from "lucide-react"

import type { KitConfig } from "@/lib/kit-config"
import { ashyMeta } from "@/lib/ashy-meta"

export type { KitConfig } from "@/lib/kit-config"
export type { AshyMeta } from "@/lib/ashy-meta"

export const kitConfig: KitConfig = {
  ...ashyMeta,
  icon: ShieldCheckIcon,
  logo: "/logo.svg",
}
