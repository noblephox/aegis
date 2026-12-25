import { cn } from "cn"

/**
 * The three dots of a menu. Drawn for the 14px text it stands beside: 3px dots
 * on a 16px box, where the icon set's are 2.3px at that size and get lost.
 */
export function MoreIcon({
  vertical = false,
  className,
  ...props
}: React.ComponentProps<"svg"> & { vertical?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      className={cn("size-4", className)}
      {...props}
    >
      {[3, 8, 13].map((at) => (
        <circle
          key={at}
          cx={vertical ? 8 : at}
          cy={vertical ? at : 8}
          r={1.5}
        />
      ))}
    </svg>
  )
}
