"use client"

import { createContext, useContext, useMemo } from "react"

import { serializeHidden } from "@/lib/column-prefs"

type TablePrefsSnapshot = {
  columns: Record<string, readonly string[]>
  pageSizes: Record<string, number>
}

const EMPTY_PREFS: TablePrefsSnapshot = {
  columns: {},
  pageSizes: {},
}

const TablePrefsContext = createContext<TablePrefsSnapshot>(EMPTY_PREFS)

/**
 * Seeds table column-visibility and page-size preferences from SSR cookies so
 * hard reloads render hidden columns and custom page sizes on the first paint
 * with zero flash/blip and zero hydration mismatch.
 */
export function TablePrefsProvider({
  initialColumns = EMPTY_PREFS.columns,
  initialPageSizes = EMPTY_PREFS.pageSizes,
  children,
}: {
  initialColumns?: Record<string, readonly string[]>
  initialPageSizes?: Record<string, number>
  children: React.ReactNode
}) {
  const value = useMemo(
    () => ({ columns: initialColumns, pageSizes: initialPageSizes }),
    [initialColumns, initialPageSizes]
  )
  return <TablePrefsContext value={value}>{children}</TablePrefsContext>
}

export function useInitialColumnPrefs(tableKey: string | null): string | null {
  const { columns } = useContext(TablePrefsContext)
  if (tableKey === null || !Object.hasOwn(columns, tableKey)) return null
  const hidden = columns[tableKey]
  return Array.isArray(hidden) ? serializeHidden(hidden) : null
}

export function useInitialPageSizePref(tableKey: string | null): string | null {
  const { pageSizes } = useContext(TablePrefsContext)
  if (tableKey === null || !Object.hasOwn(pageSizes, tableKey)) return null
  const size = pageSizes[tableKey]
  return typeof size === "number" ? String(size) : null
}
