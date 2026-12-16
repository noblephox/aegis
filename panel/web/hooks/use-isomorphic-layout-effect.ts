import { useEffect, useLayoutEffect } from "react"

/**
 * `useLayoutEffect` in the browser, `useEffect` on the server so SSR renders
 * without React's layout-effect warning.
 */
export const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect
