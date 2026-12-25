import type { ProductIcon } from "@/components/kit/app-shell"
import type { AshyMeta } from "@/lib/ashy-meta"

export type { AshyMeta } from "@/lib/ashy-meta"

/**
 * The shape of `kit.config.ts` at the project root: extends the pure
 * server-safe `AshyMeta` (lib/ashy-meta.ts) with the React `icon` component
 * used by the shell.
 */
export interface KitConfig extends AshyMeta {
  /** The product's mark (docs: /foundations/icons): lucide first, else custom SVG. */
  icon: ProductIcon
  /** Optional full-bleed brand logo URL (e.g. `"/logo.svg"`) rendered at 32px in the sidebar without the primary tile. */
  logo?: string
}
