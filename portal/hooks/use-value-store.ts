import { useState, useSyncExternalStore } from "react"

import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"

/**
 * What a provider above the page puts into its context when the value can
 * change: the store is one object for good, its readers subscribe to it.
 *
 * With the value itself in the context, a change that comes before the page's
 * own script makes React throw the served page away, with all that was typed
 * into it, show the skeleton and build the page again.
 */
export type ValueStore<T> = {
  subscribe: (onChange: () => void) => () => void
  read: () => T
  /** What the server drew, for a page that hydrates after a change. */
  readServed: () => T
  write: (value: T) => void
}

export function createValueStore<T>(served: T): ValueStore<T> {
  const listeners = new Set<() => void>()
  let current = served
  return {
    subscribe(onChange) {
      listeners.add(onChange)
      return () => {
        listeners.delete(onChange)
      }
    },
    read: () => current,
    readServed: () => served,
    write(value) {
      if (Object.is(value, current)) return
      current = value
      listeners.forEach((listener) => listener())
    },
  }
}

/** For the provider. Written before paint, so readers never lag a frame. */
export function useValueStore<T>(value: T): ValueStore<T> {
  const [store] = useState(() => createValueStore(value))
  useIsomorphicLayoutEffect(() => store.write(value), [store, value])
  return store
}

/** For the hook that reads the context. */
export function useStoredValue<T>(store: ValueStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.read, store.readServed)
}
