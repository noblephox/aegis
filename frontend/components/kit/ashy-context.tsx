"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"
import { usePathname } from "next/navigation"

import {
  createValueStore,
  useStoredValue,
  useValueStore,
  type ValueStore,
} from "@/hooks/use-value-store"
import { setUnauthorizedHandler } from "@/lib/api"
import {
  buildLoginUrl,
  safeLoginUrl,
  signInAgainUrl,
  type ResolvedAuthConfig,
} from "@/lib/auth"
import { hasUnsaved } from "@/lib/unsaved"
import { detectBasePath } from "@/lib/utils"

/** A breadcrumb ancestor a page adds that its path doesn't hold. */
export type CrumbLink = { href: string; label: string }

type CrumbContextValue = {
  /** Breadcrumb names for path segments, set by pages (SetCrumb). */
  crumbs: Record<string, string>
  /** Ancestors drawn before a segment (SetCrumb `parents`): the levels a
   *  nested page sits under that its path skips. */
  parents: Record<string, readonly CrumbLink[]>
  setCrumb: (
    segment: string,
    label: string | null,
    parents?: readonly CrumbLink[]
  ) => void
}

type AshyContextValue = CrumbContextValue & {
  /**
   * The server's `now` (ISO), fetched once by the panel layout. "Today",
   * relative ages and slot times are measured against it on SSR and initial
   * hydration so both agree; after mount `useNow` advances with the shared
   * minute clock so relative times tick live. null: `useNow` uses the browser
   * clock once hydrated (never during the server render).
   */
  now: string | null
}

// Split NowContext from CrumbContext so <SetCrumb> updates never re-render
// every <Time> leaf on the page.
const NowContext = createContext<string | null>(null)
/** Gives the address to sign in again in a second tab (SignInAgain). */
const SignInContext = createContext<() => string | null>(() => null)
/** A store, not the value: a page names itself while parts of it may still be
 *  waiting for their script (hooks/use-value-store.ts). */
const CrumbContext = createContext<ValueStore<CrumbContextValue>>(
  createValueStore<CrumbContextValue>({
    crumbs: {},
    parents: {},
    setCrumb: () => {},
  })
)

/**
 * Mounted once by the panel's layout, around AppShell:
 *
 *   <AshyProvider now={new Date().toISOString()}>
 *     <AppShell breadcrumb={<AshyBreadcrumb groups={nav} home="/" />} ...>
 */
export function AshyProvider({
  now = null,
  auth,
  children,
}: {
  now?: string | null
  /**
   * Optional runtime auth contract from `getAuthConfig()`, plus the request's
   * `method` from `getAuthMethod()`. A `401` from `/api/*` then sends the
   * browser to sign in again: in `proxy` mode to `loginUrl`; in `headers`
   * mode with an SSO session (`method: "sso"`) by reloading, so the auth
   * proxy redirects the signed-out browser to its login page. Not while a
   * form has changes: the refused save then says so, with a button that signs
   * in in a new tab (SignInAgain), and what was typed stays.
   */
  auth?: Pick<ResolvedAuthConfig, "mode" | "loginUrl"> & {
    method?: string | null
  }
  children: React.ReactNode
}) {
  const pathname = usePathname() ?? ""
  const authMode = auth?.mode
  const authLoginUrl = auth?.loginUrl
  const authMethod = auth?.method
  useEffect(() => {
    if (authMode === "headers" && authMethod === "sso") {
      setUnauthorizedHandler(() => {
        if (typeof window === "undefined" || hasUnsaved()) return
        // One reload per 10 s at most: if the API keeps answering 401 while
        // pages still load, reloading again would only loop.
        const key = "ashy:session-reload"
        const now = Date.now()
        const last = Number(window.sessionStorage.getItem(key) ?? 0)
        if (now - last < 10_000) return
        window.sessionStorage.setItem(key, String(now))
        window.location.reload()
      })
      return () => setUnauthorizedHandler(null)
    }
    if (authMode !== "proxy" || !authLoginUrl) {
      setUnauthorizedHandler(null)
      return
    }
    let redirecting = false
    let resetTimer: number | null = null
    setUnauthorizedHandler(() => {
      if (typeof window === "undefined" || redirecting || hasUnsaved()) return
      const safeTarget = safeLoginUrl(authLoginUrl)
      let target: URL
      try {
        target = new URL(safeTarget, window.location.origin)
      } catch {
        return
      }
      const norm = (value: string) => value.replace(/\/+$/, "") || "/"
      const sameOrigin = target.origin === window.location.origin
      if (
        sameOrigin &&
        norm(target.pathname) === norm(window.location.pathname)
      ) {
        return
      }
      redirecting = true
      resetTimer = window.setTimeout(() => {
        redirecting = false
        resetTimer = null
      }, 2000)
      const externalPortal = !sameOrigin
      const next = externalPortal
        ? window.location.href
        : `${window.location.pathname}${window.location.search}`
      window.location.replace(
        buildLoginUrl(safeTarget, next, { expired: true })
      )
    })
    return () => {
      if (resetTimer !== null) window.clearTimeout(resetTimer)
      setUnauthorizedHandler(null)
    }
  }, [authMode, authLoginUrl, authMethod])
  const signIn = useCallback(
    () =>
      signInAgainUrl(
        authMode && {
          mode: authMode,
          loginUrl: authLoginUrl ?? "",
          method: authMethod,
        },
        `${window.location.origin}${detectBasePath(window.location.pathname, pathname)}/`
      ),
    [authMode, authLoginUrl, authMethod, pathname]
  )
  const [crumbs, setCrumbs] = useState<Record<string, string>>({})
  const [parents, setParents] = useState<Record<string, readonly CrumbLink[]>>(
    {}
  )
  const [seenPathname, setSeenPathname] = useState(pathname)
  if (seenPathname !== pathname) {
    setSeenPathname(pathname)
    if (pathname) {
      const segments = new Set(pathname.split("/").filter(Boolean))
      const entries = Object.entries(crumbs)
      const kept = entries.filter(([segment]) => segments.has(segment))
      if (kept.length !== entries.length) {
        setCrumbs(Object.fromEntries(kept))
      }
      const parentEntries = Object.entries(parents)
      const keptParents = parentEntries.filter(([segment]) =>
        segments.has(segment)
      )
      if (keptParents.length !== parentEntries.length) {
        setParents(Object.fromEntries(keptParents))
      }
    }
  }
  // Stable, so a page's SetCrumb effect runs once per label, not per change.
  const setCrumb = useCallback(
    (segment: string, label: string | null, links?: readonly CrumbLink[]) => {
      setCrumbs((current) => {
        if (label === null) {
          if (!(segment in current)) return current
          const next = { ...current }
          delete next[segment]
          return next
        }
        return current[segment] === label
          ? current
          : { ...current, [segment]: label }
      })
      setParents((current) => {
        if (label === null || !links?.length) {
          if (!(segment in current)) return current
          const next = { ...current }
          delete next[segment]
          return next
        }
        return JSON.stringify(current[segment]) === JSON.stringify(links)
          ? current
          : { ...current, [segment]: links }
      })
    },
    []
  )
  const crumbValue = useMemo<CrumbContextValue>(
    () => ({ crumbs, parents, setCrumb }),
    [crumbs, parents, setCrumb]
  )
  const crumbStore = useValueStore(crumbValue)
  return (
    <NowContext value={now}>
      <SignInContext value={signIn}>
        <CrumbContext value={crumbStore}>{children}</CrumbContext>
      </SignInContext>
    </NowContext>
  )
}

// One shared browser minute clock. Read through useSyncExternalStore, whose
// server snapshot is null so the server render and hydration agree; the client
// subscribes after mount and ticks every minute.
let clientClockMs: number | null = null
const nowAnchors = new Map<string, number>()
const clockListeners = new Set<() => void>()
let clockTimer: ReturnType<typeof setInterval> | null = null
function subscribeClock(listener: () => void) {
  if (!clockListeners.size) {
    clientClockMs = Date.now()
    clockTimer = setInterval(() => {
      clientClockMs = Date.now()
      for (const l of clockListeners) l()
    }, 60_000)
  }
  clockListeners.add(listener)
  return () => {
    clockListeners.delete(listener)
    if (!clockListeners.size && clockTimer) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }
}
const readClockMs = () => clientClockMs ?? (clientClockMs = Date.now())
const serverClockMs = () => null

const resolvedNowCache = new Map<string, string>()

function resolveNowIso(now: string | null, clockMs: number): string {
  const cacheKey = `${now ?? ""}\0${clockMs}`
  const hit = resolvedNowCache.get(cacheKey)
  if (hit !== undefined) return hit
  let resolved: string
  if (now === null) {
    resolved = new Date(clockMs).toISOString()
  } else {
    const base = Date.parse(now)
    if (!Number.isFinite(base)) {
      resolved = new Date(clockMs).toISOString()
    } else {
      let anchor = nowAnchors.get(now)
      if (anchor === undefined) {
        anchor = clockMs
        if (nowAnchors.size > 32) nowAnchors.clear()
        nowAnchors.set(now, anchor)
      }
      const elapsed = Math.max(0, clockMs - anchor)
      resolved = new Date(base + elapsed).toISOString()
    }
  }
  if (resolvedNowCache.size > 16) resolvedNowCache.clear()
  resolvedNowCache.set(cacheKey, resolved)
  return resolved
}

/**
 * The panel's `now` as ISO: seeded from the server's `now` (AshyProvider) so
 * SSR and hydration agree, then advancing with the shared minute clock after
 * mount so `<Time mode="ago">` and `<RelativeTime>` tick live. Without a
 * server `now`, returns null during SSR/hydration and the browser clock after.
 */
export function useNow(): string | null {
  const now = useContext(NowContext)
  const clockMs = useSyncExternalStore(
    subscribeClock,
    readClockMs,
    serverClockMs
  )
  if (clockMs === null) return now
  return resolveNowIso(now, clockMs)
}

/** The address to sign in again in a second tab, asked for in the browser. */
export const useSignInAgain = () => useContext(SignInContext)

export function useAshy(): AshyContextValue {
  const now = useContext(NowContext)
  const { crumbs, parents, setCrumb } = useStoredValue(useContext(CrumbContext))
  return useMemo(
    () => ({ now, crumbs, parents, setCrumb }),
    [now, crumbs, parents, setCrumb]
  )
}
