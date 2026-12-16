"use client"

import { isValidElement, useEffect, useRef } from "react"

import {
  registerCommands,
  registerPaletteSearch,
  type Command,
  type PaletteSearch,
} from "@/lib/commands"

const iconTypeIds = new WeakMap<object, number>()
let nextIconTypeId = 1

function iconIdentity(icon: React.ReactNode): string {
  if (icon === null || icon === undefined || icon === false) return ""
  if (isValidElement(icon)) {
    const type = icon.type
    let typeKey: string
    if (typeof type === "string") {
      typeKey = type
    } else if (
      typeof type === "function" ||
      (typeof type === "object" && type !== null)
    ) {
      let id = iconTypeIds.get(type as object)
      if (id === undefined) {
        id = nextIconTypeId++
        iconTypeIds.set(type as object, id)
      }
      typeKey = `#${id}`
    } else {
      typeKey = String(type)
    }
    return icon.key !== null ? `${typeKey}:${String(icon.key)}` : typeKey
  }
  return String(icon)
}

/**
 * Registers a page's commands with the command palette while the calling
 * component is mounted, and removes them on unmount.
 *
 *   useCommands([
 *     { id: "jobs:retry-failed", label: "Retry failed jobs",
 *       icon: <PlayIcon />, run: () => runFailed() },
 *     { id: "jobs:new", label: "New job", href: "/jobs/new" },
 *   ])
 *
 * Pass a fresh array every render if that is easiest: commands re-register
 * only when an id, label, group, keyword, shortcut, icon or href changes, and
 * `run` always calls the latest closure.
 */
export function useCommands(commands: readonly Command[]) {
  const latest = useRef(commands)
  useEffect(() => {
    latest.current = commands
  })
  const signature = commands
    .map((c) =>
      [
        c.id,
        c.label,
        c.group,
        c.href,
        c.shortcut,
        c.keywords?.join(" "),
        iconIdentity(c.icon),
      ].join("\u0001")
    )
    .join("\u0002")

  useEffect(() => {
    const stable: Command[] = latest.current.map((command) =>
      command.href !== undefined
        ? command
        : {
            ...command,
            run: () => latest.current.find((c) => c.id === command.id)?.run?.(),
          }
    )
    return registerCommands(stable)
    // `signature` stands for the commands' identity; `run` is read late.
  }, [signature])
}

/**
 * Plugs an entity search into the command palette while the calling
 * component is mounted (mount it in the panel's layout to search from every
 * page). `search` is read late, so an inline function is fine.
 *
 *   usePaletteSearch({
 *     id: "jobs",
 *     name: "Jobs",
 *     icon: <ListIcon />,
 *     search: async (q, signal) =>
 *       (await api.jobs({ q, limit: "8" }, { signal })).items.map((j) => ({
 *         id: j.id, label: j.name, href: `/jobs/${j.id}`, detail: j.state,
 *       })),
 *     listHref: (q) => `/jobs?q=${encodeURIComponent(q)}`,
 *   })
 */
export function usePaletteSearch(source: PaletteSearch) {
  const latest = useRef(source)
  useEffect(() => {
    latest.current = source
  })
  const { id, name, minLength } = source
  const hasList = source.listHref !== undefined
  const iconSig = iconIdentity(source.icon)
  useEffect(
    () =>
      registerPaletteSearch({
        id,
        name,
        minLength,
        icon: latest.current.icon,
        search: (query, signal) => latest.current.search(query, signal),
        listHref: hasList
          ? (query) => latest.current.listHref?.(query) ?? ""
          : undefined,
      }),
    [id, name, minLength, hasList, iconSig]
  )
}
