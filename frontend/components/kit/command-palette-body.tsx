"use client"

// The palette's list (cmdk), loaded on demand by command-palette.tsx: the
// trigger, the shortcuts and the dialog stay in the shared bundle, this
// stays out of it. Keep the two files together.

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { usePathname } from "next/navigation"
import {
  ContrastIcon,
  CornerDownRightIcon,
  FileTextIcon,
  HistoryIcon,
  SearchIcon,
} from "lucide-react"

import { useColorTheme } from "@/components/theme-provider"
import { trailLabel, useTrailEntries } from "@/components/kit/nav-trail"
import type { NavGroup } from "@/components/kit/shell-nav"
import { Spinner } from "@/components/ui/spinner"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  useCommandState,
} from "@/components/ui/command"
import {
  getCommands,
  getPaletteSearches,
  getServerCommands,
  getServerPaletteSearches,
  paletteFilter,
  recentFilters,
  subscribeCommands,
  subscribePaletteSearches,
  type Command as PaletteCommand,
  type PaletteEntry,
  type PaletteSearch,
  type PaletteSearchItem,
} from "@/lib/commands"
import { inSentence, plural } from "@/lib/format"
import { safeHref } from "@/lib/safe-href"
import { MODES } from "@/lib/themes"
import { cn } from "@/lib/utils"
import { MODE_ICON } from "@/components/kit/theme-switcher"
import { useGuardedPush } from "@/components/kit/leave-guard"
import { usePendingPhase } from "@/hooks/use-pending-phase"

// The appearance menu's words (ThemeSwitcher): Mode, Neutral, Accent.
const MODE_ROWS = MODES.map((mode) => ({
  value: mode.id,
  label: `Mode: ${mode.label}`,
  words: `${mode.id} mode${mode.id === "light" ? " sidebar night" : ""}`,
  icon: MODE_ICON[mode.id],
}))

const RECENT_LIMIT = 5
const SEARCH_DEBOUNCE_MS = 200
/** The longest Enter waits for a search that is slow or never answers. */
const ENTER_WAIT_MS = 5000

/**
 * Entity results are the source's own matches: never filtered again. They
 * rank just under a page or command whose label starts with the text, so
 * "rules" + Enter opens the Rules page; a source's "Search items for ..."
 * row ranks last, so a search that finds nothing sinks to the end.
 */
const SEARCH_PREFIX = "search:"
const LIST_ROW_SCORE = 0.1
const RESULT_SCORE = 0.85
/**
 * What the entity searches found, for screen readers. None of them, while a page
 * or an action is lit, is not "0 results": the lit row is read by itself.
 */
function Found({ count, ready }: { count: number; ready: boolean }) {
  const rows = useCommandState((state) => state.filtered.count)
  return (
    <p role="status" className="sr-only">
      {!ready
        ? ""
        : count > 0
          ? `${plural(count, "result")} found`
          : rows === 0
            ? "Nothing matches"
            : ""}
    </p>
  )
}

/**
 * The Appearance rows change the panel, so they are found less easily than
 * what the reader came to open: every word typed must start one of the row's
 * own words ("pay" is not "Papaya"), and they rank just under the results.
 */
const SETTING_SCORE = 0.84
const isSetting = (value: string) =>
  /^(mode|contrast|gray|color-theme):/.test(value)
const matchesSetting = (
  search: string,
  keywords: readonly string[] = [],
  whole = false
) => {
  // "Mode: Dark" is the words "mode" and "dark".
  const words = (value: string) =>
    value.toLowerCase().replace(/\b:/g, "").split(/\s+/).filter(Boolean)
  const own = words(keywords.join(" "))
  const typed = words(search)
  return typed.every((word) =>
    own.some((w) => (whole ? w === word : w.startsWith(word)))
  )
}
const settingScore = (search: string, keywords?: readonly string[]) =>
  matchesSetting(search, keywords) ? SETTING_SCORE : 0
const isListRow = (value: string) =>
  value.startsWith(SEARCH_PREFIX) && value.endsWith(":*")
export const paletteScore = (
  value: string,
  search: string,
  keywords?: string[]
) =>
  value.startsWith(SEARCH_PREFIX)
    ? isListRow(value)
      ? LIST_ROW_SCORE
      : RESULT_SCORE
    : isSetting(value)
      ? settingScore(search, keywords)
      : paletteFilter(value, search, keywords)

type SearchResult = {
  query: string
  status: "idle" | "loading" | "done" | "failed"
  items: readonly PaletteSearchItem[]
}

/**
 * Runs every registered entity search for `query`, debounced; a newer
 * query or closing the palette aborts the requests still running.
 * Never flips into `"loading"` during the idle typing debounce window.
 */
function useEntitySearch(
  sources: readonly PaletteSearch[],
  query: string,
  open: boolean,
  resetKey: number
) {
  const [results, setResults] = useState<Record<string, SearchResult>>({})
  const [seenReset, setSeenReset] = useState(resetKey)
  if (seenReset !== resetKey) {
    setSeenReset(resetKey)
    setResults({})
  }
  const text = query.trim()
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const active = sources.filter((s) => text.length >= (s.minLength ?? 2))
    if (!active.length) return
    const timer = window.setTimeout(() => {
      setResults((current) => {
        const next: Record<string, SearchResult> = {}
        for (const source of active)
          next[source.id] = {
            query: text,
            status: "loading",
            items:
              current[source.id]?.query === text
                ? current[source.id].items
                : [],
          }
        return next
      })
      for (const source of active) {
        source.search(text, controller.signal).then(
          (items) => {
            if (controller.signal.aborted) return
            setResults((current) => ({
              ...current,
              [source.id]: { query: text, status: "done", items },
            }))
          },
          () => {
            if (controller.signal.aborted) return
            setResults((current) => ({
              ...current,
              [source.id]: { query: text, status: "failed", items: [] },
            }))
          }
        )
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [sources, text, open])
  return results
}

export type PaletteBodyProps = {
  nav: NavGroup[]
  index?: readonly PaletteEntry[]
  commandGroups?: readonly string[]
  /** False while the dialog animates closed. */
  open: boolean
  /** Incremented once the close animation finishes (`onOpenChangeComplete`). */
  resetKey?: number
  /** Closes the palette (before a chosen row runs). */
  onClose: () => void
}

export default function CommandPaletteBody({
  nav,
  index,
  commandGroups,
  open,
  resetKey,
  onClose,
}: PaletteBodyProps) {
  const [query, setQuery] = useState("")
  // The highlighted row (cmdk's value): the first one, see below.
  const [selected, setSelected] = useState("")
  // The text Enter was pressed for while a record could still come first.
  const [enterFor, setEnterFor] = useState("")
  // Defer clearing search text until the dialog close animation finishes
  // (`resetKey` increments on `onOpenChangeComplete(false)`), or immediately
  // if reopened before the exit finished.
  const [seenReset, setSeenReset] = useState(resetKey ?? 0)
  const [wasOpen, setWasOpen] = useState(open)
  const [reopenCount, setReopenCount] = useState(0)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setQuery("")
      setSelected("")
      setEnterFor("")
      setReopenCount((n) => n + 1)
    }
  }
  if (resetKey !== undefined && seenReset !== resetKey) {
    setSeenReset(resetKey)
    setQuery("")
    setSelected("")
  }
  const effectiveReset = (resetKey ?? 0) + reopenCount
  const push = useGuardedPush()
  const pathname = usePathname()
  const {
    mode: activeMode,
    setMode,
    scheme,
    colorTheme,
    setColorTheme,
    themes: colorThemes,
    colorGray,
    setColorGray,
    grays,
    colorContrast,
    setColorContrast,
    contrasts,
  } = useColorTheme()
  const commands = useSyncExternalStore(
    subscribeCommands,
    getCommands,
    getServerCommands
  )
  const sources = useSyncExternalStore(
    subscribePaletteSearches,
    getPaletteSearches,
    getServerPaletteSearches
  )
  const results = useEntitySearch(sources, query, open, effectiveReset)
  const trail = useTrailEntries()

  const text = query.trim()
  const searching = sources.filter(
    (source) => text.length >= (source.minLength ?? 2)
  )
  const unanswered = (source: PaletteSearch) => {
    const res = results[source.id]
    return !res || res.query !== text || res.status === "loading"
  }
  const busy = searching.some(unanswered)
  // Records are listed in the order of their sources: another one can still
  // come first only while a source before the first records has not answered.
  const leading = searching.find(
    (source) => unanswered(source) || results[source.id].items.length
  )
  const undecided = leading !== undefined && unanswered(leading)

  const inputRef = useRef<HTMLInputElement>(null)
  // The first row is lit, and stays the first row as results arrive, until
  // the reader moves the highlight; a new letter starts over.
  const moved = useRef(false)
  const pointerAt = useRef<{ x: number; y: number } | null>(null)
  // cmdk lights a row by itself too, before the groups are ranked: look again.
  const [ownPicks, setOwnPicks] = useState(0)
  const selectedRef = useRef(selected)
  useEffect(() => {
    selectedRef.current = selected
  })
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const listId = inputRef.current?.getAttribute("aria-controls")
      const list = listId ? document.getElementById(listId) : null
      if (!list) return
      const items = Array.from(
        list.querySelectorAll<HTMLElement>(
          "[cmdk-item]:not([aria-disabled=true])"
        )
      )
      const current = items.find(
        (el) => el.getAttribute("data-value") === selectedRef.current
      )
      // The groups may just have moved: keep the reader's row in view, or
      // the top of the list (its heading).
      if (moved.current && current) {
        current.scrollIntoView({ block: "nearest" })
        return
      }
      if (items[0] !== current)
        setSelected(items[0]?.getAttribute("data-value") ?? "")
      list.scrollTop = 0
      if (!undecided && text && enterFor === text) {
        setEnterFor("")
        items[0]?.click()
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [text, undecided, results, ownPicks, enterFor])
  useEffect(() => {
    if (!open || !enterFor) return
    const timer = window.setTimeout(() => {
      setEnterFor("")
      const listId = inputRef.current?.getAttribute("aria-controls")
      const list = listId ? document.getElementById(listId) : null
      list
        ?.querySelector<HTMLElement>("[cmdk-item][data-selected=true]")
        ?.click()
    }, ENTER_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [open, enterFor])
  // Opened before this code arrived, the dialog's initial focus found no
  // input: take it here. Normally the dialog has already given it.
  useEffect(() => {
    const input = inputRef.current
    if (input && document.activeElement !== input) input.focus()
  }, [])

  function choose(action: () => void) {
    onClose()
    // After the close has handed focus back, so the command can move it.
    window.setTimeout(action, 0)
  }
  // Same-origin paths only: a command built from data with an off-site href
  // just closes the palette.
  const go = (href: string) =>
    choose(() => {
      const target = safeHref(href)
      if (target) push(target)
    })
  const runCommand = (command: PaletteCommand) =>
    command.href !== undefined ? go(command.href) : choose(command.run)

  // Page commands by group, in registration order.
  const groups = new Map<string, PaletteCommand[]>()
  for (const command of commands) {
    const group = command.group ?? "This page"
    if (commandGroups && !commandGroups.includes(group)) continue
    groups.set(group, [...(groups.get(group) ?? []), command])
  }
  // The static index by group, in its own order.
  const indexGroups = new Map<string, PaletteEntry[]>()
  for (const entry of index ?? [])
    indexGroups.set(entry.group, [
      ...(indexGroups.get(entry.group) ?? []),
      entry,
    ])
  const found = searching.reduce((n, source) => {
    const res = results[source.id]
    return n + (res && res.query === text ? res.items.length : 0)
  }, 0)

  // Flatten collapsible NavItem.children so nested NavSubItem routes are
  // indexed and deduplicated in `navHrefs`, rather than listing the non-link
  // collapsible parent trigger (matches ShellNav and ShellBreadcrumb).
  const navGroups = nav.map((group) => {
    const groupLabel = group.label ?? ""
    const items = group.items.flatMap((item) => {
      if (item.children && item.children.length > 0) {
        return item.children.map((sub) => ({
          href: sub.href,
          label: sub.label,
          icon: item.icon,
          keywords: [
            sub.label,
            item.label,
            groupLabel,
            ...(item.keywords ?? []),
          ],
        }))
      }
      return [
        {
          href: item.href,
          label: item.label,
          icon: item.icon,
          keywords: [item.label, groupLabel, ...(item.keywords ?? [])],
        },
      ]
    })
    return { group, items }
  })

  // The latest distinct pages before this one, newest first, that have a
  // title. One that is just a nav link (no filters) is left to the nav.
  const navHrefs = new Set(
    navGroups.flatMap(({ items }) => items.map((i) => i.href))
  )
  const seen = new Set<string>([pathname])
  const recent = [...trail]
    .reverse()
    .filter((entry) => {
      if (seen.has(entry.path) || !entry.title) return false
      seen.add(entry.path)
      return !navHrefs.has(entry.url)
    })
    .slice(0, RECENT_LIMIT)
    .map((entry) => {
      const filters = recentFilters(entry.url)
      const title = trailLabel(entry)
      return { ...entry, label: filters ? `${title} · ${filters}` : title }
    })

  // Groups are listed best match first: cmdk ranks the rows inside a group
  // but not the groups (its group sort never finds them), so the first row,
  // the one Enter opens, is the best match of all.
  const rankOf = (
    rows: readonly (readonly string[])[],
    score = (kw: readonly string[]) => paletteFilter("", text, [...kw])
  ) => (text ? Math.max(0, ...rows.map(score)) : 1)
  const block = (rank: number, node: React.ReactElement) => ({ rank, node })
  const modeKeywords = (mode: (typeof MODE_ROWS)[number]) => [
    mode.label,
    mode.words,
    "theme",
    "appearance",
  ]
  const contrastKeywords = (level: (typeof contrasts)[number]) => [
    `Contrast: ${level.label}`,
    level.label,
    level.id,
    "contrast",
    "theme",
    "appearance",
  ]
  const grayKeywords = (gray: (typeof grays)[number]) => [
    `Base: ${gray.label}`,
    gray.label,
    gray.id,
    "base",
    "neutral",
    "gray",
    "grey",
    "tint",
    "background",
    "theme",
    "appearance",
  ]
  const accentKeywords = (preset: (typeof colorThemes)[number]) => [
    `Accent: ${preset.label}`,
    preset.label,
    preset.id,
    "accent",
    "theme",
    "color",
    "palette",
    "appearance",
  ]

  // Every setting's words by its row's value.
  const settings = new Map<string, string[]>([
    ...MODE_ROWS.map((m) => [`mode:${m.value}`, modeKeywords(m)] as const),
    ...contrasts.map((c) => [`contrast:${c.id}`, contrastKeywords(c)] as const),
    ...grays.map((g) => [`gray:${g.id}`, grayKeywords(g)] as const),
    ...colorThemes.map(
      (t) => [`color-theme:${t.id}`, accentKeywords(t)] as const
    ),
  ])

  const blocks = [
    ...searching.map((source) => {
      const raw = results[source.id]
      const result = raw && raw.query === text ? raw : undefined
      const status: SearchResult["status"] = result?.status ?? "idle"
      const items = result?.items ?? []
      return block(
        items.length ? RESULT_SCORE : LIST_ROW_SCORE,
        <CommandGroup key={source.id} heading={source.name}>
          {items.map((item) => (
            <CommandItem
              key={item.id}
              value={`${SEARCH_PREFIX}${source.id}:${item.id}`}
              keywords={[
                item.label,
                ...(item.secondary ? [item.secondary] : []),
                ...(item.keywords ?? []),
              ]}
              onSelect={() => go(item.href)}
            >
              {source.icon ?? <CornerDownRightIcon aria-hidden />}
              {/* NameLine's rule at the row's own height: an id that does
                        not fit drops to a second line, which is clipped away. */}
              <span className="flex h-5 min-w-[40%] flex-1 flex-wrap content-start items-baseline gap-x-1.5 gap-y-5 overflow-hidden">
                <span className="max-w-full min-w-0 truncate">
                  {item.label}
                </span>
                {item.secondary ? (
                  <span
                    translate="no"
                    className="font-mono text-xs whitespace-nowrap text-muted-foreground group-data-selected/command-item:text-foreground"
                  >
                    {item.secondary}
                  </span>
                ) : null}
              </span>
              {/* On a phone a row with an id has no room for the hint too. */}
              {item.detail ? (
                <span
                  data-slot="command-shortcut"
                  className={cn(
                    "ml-auto max-w-[50%] min-w-0 shrink truncate text-right text-xs text-muted-foreground group-data-selected/command-item:text-foreground",
                    item.secondary && "max-sm:hidden"
                  )}
                >
                  {item.detail}
                </span>
              ) : null}
            </CommandItem>
          ))}
          {source.listHref ? (
            <CommandItem
              value={`${SEARCH_PREFIX}${source.id}:*`}
              keywords={[`Search ${source.name}`]}
              onSelect={() => go(source.listHref?.(text) ?? "")}
            >
              <SearchIcon aria-hidden />
              <span className="min-w-0 truncate">
                Search {inSentence(source.name)} for “{text}”
              </span>
              <SearchState status={status} empty={!items.length} />
            </CommandItem>
          ) : (
            <SearchState status={status} empty={!items.length} row />
          )}
        </CommandGroup>
      )
    }),
    ...[...groups].map(([heading, items]) =>
      block(
        rankOf(items.map((c) => [c.label, ...(c.keywords ?? [])])),
        <CommandGroup key={`cmd:${heading}`} heading={heading}>
          {items.map((command) => (
            <CommandItem
              key={command.id}
              value={`cmd:${command.id}`}
              keywords={[command.label, ...(command.keywords ?? [])]}
              onSelect={() => runCommand(command)}
            >
              {command.icon ?? <CornerDownRightIcon aria-hidden />}
              <span className="min-w-0 truncate">{command.label}</span>
              {command.shortcut ? (
                <CommandShortcut>{command.shortcut}</CommandShortcut>
              ) : null}
            </CommandItem>
          ))}
        </CommandGroup>
      )
    ),
    ...(recent.length
      ? [
          block(
            rankOf(recent.map((entry) => [entry.label, entry.path])),
            <CommandGroup key="recent" heading="Recent">
              {recent.map((entry) => (
                <CommandItem
                  key={entry.path}
                  value={`recent:${entry.url}`}
                  keywords={[entry.label, entry.path]}
                  onSelect={() => go(entry.url)}
                >
                  <HistoryIcon aria-hidden />
                  <span className="min-w-0 truncate">{entry.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ),
        ]
      : []),
    ...navGroups.map(({ group, items }, index) =>
      block(
        rankOf(items.map((item) => item.keywords)),
        <CommandGroup
          key={`nav:${group.label ?? index}`}
          heading={group.label ?? "Pages"}
        >
          {items.map((item) => (
            <CommandItem
              key={item.href}
              value={`nav:${item.href}`}
              keywords={item.keywords}
              data-checked={item.href === pathname || undefined}
              onSelect={() => go(item.href)}
            >
              {item.icon ?? <CornerDownRightIcon aria-hidden />}
              <span className="min-w-0 truncate">{item.label}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      )
    ),
    // The index is long: listed once the reader types.
    ...(text ? [...indexGroups] : []).map(([heading, entries]) =>
      block(
        rankOf(
          entries.map((entry) => [
            entry.label,
            heading,
            ...(entry.keywords ?? []),
          ])
        ),
        <CommandGroup key={`index:${heading}`} heading={heading}>
          {entries.map((entry) => (
            <CommandItem
              key={entry.href}
              value={`index:${entry.href}`}
              keywords={[entry.label, heading, ...(entry.keywords ?? [])]}
              onSelect={() => go(entry.href)}
            >
              <FileTextIcon aria-hidden />
              <span className="min-w-0 truncate">{entry.label}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      )
    ),
    block(
      rankOf([...settings.values()], (kw) => settingScore(text, kw)),
      <CommandGroup key="appearance" heading="Appearance">
        {MODE_ROWS.map((mode) => {
          const { value, label, icon: Icon } = mode
          return (
            <CommandItem
              key={value}
              value={`mode:${value}`}
              keywords={modeKeywords(mode)}
              data-checked={activeMode === value || undefined}
              onSelect={() => choose(() => setMode(value))}
            >
              <Icon aria-hidden />
              <span className="min-w-0 truncate">{label}</span>
              {/* D goes to Dark (and back, ThemeProvider): shown on the row it goes to. */}
              {value === "dark" && scheme !== "dark" ? (
                <CommandShortcut aria-hidden>D</CommandShortcut>
              ) : null}
            </CommandItem>
          )
        })}
        {contrasts.map((level) => (
          <CommandItem
            key={level.id}
            value={`contrast:${level.id}`}
            keywords={contrastKeywords(level)}
            data-checked={colorContrast === level.id || undefined}
            onSelect={() => choose(() => setColorContrast(level.id))}
          >
            <ContrastIcon aria-hidden />
            <span className="min-w-0 truncate">Contrast: {level.label}</span>
          </CommandItem>
        ))}
        {grays.map((gray) => (
          <CommandItem
            key={gray.id}
            value={`gray:${gray.id}`}
            keywords={grayKeywords(gray)}
            data-checked={colorGray === gray.id || undefined}
            onSelect={() => choose(() => setColorGray(gray.id))}
          >
            <span
              aria-hidden="true"
              className="inline-flex size-4 shrink-0 items-center justify-center"
            >
              <span
                className="size-2.5 rounded-full ring-1 ring-swatch-line"
                style={{
                  backgroundColor: gray.swatches[scheme][colorContrast].fill,
                }}
              />
            </span>
            <span className="min-w-0 truncate">Base: {gray.label}</span>
          </CommandItem>
        ))}
        {colorThemes.map((preset) => (
          <CommandItem
            key={preset.id}
            value={`color-theme:${preset.id}`}
            keywords={accentKeywords(preset)}
            data-checked={colorTheme === preset.id || undefined}
            onSelect={() => choose(() => setColorTheme(preset.id))}
          >
            <span
              aria-hidden="true"
              className="inline-flex size-4 shrink-0 items-center justify-center"
            >
              <span
                className="size-2.5 rounded-full ring-1 ring-swatch-line"
                style={{
                  backgroundColor: preset.swatches[scheme][colorContrast].fill,
                }}
              />
            </span>
            <span className="min-w-0 truncate">Accent: {preset.label}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    ),
  ].toSorted((a, b) => b.rank - a.rank)

  // vimBindings off: Ctrl+K is the palette's own toggle.
  return (
    <Command
      surface="popover"
      label="Search pages and actions"
      filter={paletteScore}
      value={selected}
      onValueChange={(value) => {
        setSelected(value)
        if (!moved.current) setOwnPicks((n) => n + 1)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (/^(Arrow(Up|Down)|Home|End)$/.test(event.key)) {
          moved.current = true
          setEnterFor("")
        } else if (event.key === "Enter" && text && !moved.current) {
          // The highlight follows new records a frame late: ask the list
          // which row is first.
          event.preventDefault()
          const first = event.currentTarget.querySelector<HTMLElement>(
            "[cmdk-item]:not([aria-disabled=true])"
          )
          const words = settings.get(first?.dataset.value ?? "")?.slice(0, 1)
          // While a record can still take the first place, a quick Enter
          // waits for it, then runs the first row (the lit one when the
          // records take too long). A page or an action found by its label
          // stays first, and a setting whose label is typed in whole words
          // ("dark mode") is meant: those run at once.
          if (
            undecided &&
            blocks[0].rank < RESULT_SCORE &&
            !matchesSetting(text, words, true)
          )
            setEnterFor(text)
          else first?.click()
        }
      }}
      onPointerMoveCapture={(event) => {
        // Rows that move under a resting mouse are no choice (WebKit reports
        // them as a move): only a new position lights a row.
        const last = pointerAt.current
        const { clientX: x, clientY: y } = event
        pointerAt.current = { x, y }
        if (!last || (last.x === x && last.y === y)) event.stopPropagation()
        else if ((event.target as Element).closest("[cmdk-item]")) {
          moved.current = true
          setEnterFor("")
        }
      }}
      loop
      vimBindings={false}
      // min-w-0: a grid item, so a long row truncates instead of widening
      // the dialog past a phone's edge.
      className="min-w-0 rounded-none!"
    >
      <CommandInput
        ref={inputRef}
        className="max-sm:pr-9 pointer-coarse:pr-9"
        placeholder="Search pages and actions..."
        value={query}
        onValueChange={(value) => {
          moved.current = false
          setEnterFor("")
          setQuery(value)
        }}
      />
      <Found count={found} ready={searching.length > 0 && !busy} />
      <CommandList className="h-[min(calc(var(--cmdk-list-height)+0.5rem),var(--palette-list-h))] max-h-(--palette-list-h)">
        <CommandEmpty>Nothing matches.</CommandEmpty>
        {blocks.map((entry) => entry.node)}
      </CommandList>
    </Command>
  )
}

/** The end of an entity search's row: searching (anti-blink), failed, or nothing found. */
function SearchState({
  status,
  empty,
  row = false,
}: {
  status: SearchResult["status"]
  empty: boolean
  row?: boolean
}) {
  const { show: showLoading } = usePendingPhase(status === "loading", {
    delayMs: 150,
    minVisibleMs: 350,
  })
  let content: React.ReactNode = null
  if (showLoading) {
    content = (
      <span
        data-slot="command-shortcut"
        className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground group-data-selected/command-item:text-foreground"
      >
        <Spinner className="size-3.5" aria-hidden />
        Searching...
      </span>
    )
  } else if (status === "failed") {
    content = (
      <span
        data-slot="command-shortcut"
        className="ml-auto shrink-0 text-xs text-muted-foreground group-data-selected/command-item:text-foreground"
      >
        Search failed
      </span>
    )
  } else if (status === "done" && empty) {
    content = (
      <span
        data-slot="command-shortcut"
        className="ml-auto shrink-0 text-xs text-muted-foreground group-data-selected/command-item:text-foreground"
      >
        No matches
      </span>
    )
  }
  if (!content) return null
  if (!row) return content
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground">
      {content}
    </div>
  )
}
