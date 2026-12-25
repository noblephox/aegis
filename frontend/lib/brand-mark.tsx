import { ImageResponse } from "next/og"

import { ashyMeta } from "@/lib/ashy-meta"

const DEFAULT_TILE = "#18181b"
const DEFAULT_GLYPH = "#fafafa"

/**
 * Draws the product's tile as a picture, in the colours of `ashyMeta.brand`.
 * Nothing uses it as shipped: the favicon and the Apple touch icon are the
 * files `app/icon.svg` and `app/apple-icon.png`. To draw them instead, delete
 * the two and add `app/icon.tsx` (`export default () => brandMark(32)`) and
 * `app/apple-icon.tsx` (`brandMark(180, { rounded: false })`).
 */
export function brandMark(
  size: number,
  { rounded = true }: { rounded?: boolean } = {}
) {
  const tile = ashyMeta.brand?.tile ?? DEFAULT_TILE
  const glyph = ashyMeta.brand?.glyph ?? DEFAULT_GLYPH
  const radius = rounded ? Math.round(size * 0.22) : 0
  const iconSize = Math.round(size * 0.58)

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: tile,
          borderRadius: radius,
        }}
      >
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 24 24"
          fill="none"
          stroke={glyph}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M3 9h18" />
          <path d="M9 21V9" />
        </svg>
      </div>
    ),
    { width: size, height: size }
  )
}
