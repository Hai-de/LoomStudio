import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeLocalStorage } from '../../../shared/browser/safe-local-storage.js'

export type ResourceFrecencyEntry = {
  count: number
  lastUsedAt: number
}

type ResourceFrecencyStore = {
  byEndpoint: Record<string, Record<string, ResourceFrecencyEntry>>
  recordVisit(endpoint: string, resourceId: string): void
}

const HALF_LIFE_MS = 3 * 24 * 60 * 60 * 1000
const MAX_ENTRIES_PER_ENDPOINT = 100

export function scoreResourceFrecency(
  entry: ResourceFrecencyEntry | undefined,
  now = Date.now(),
): number {
  if (!entry || entry.count <= 0) return 0
  const ageMs = Math.max(0, now - entry.lastUsedAt)
  const decay = Math.pow(0.5, ageMs / HALF_LIFE_MS)
  return decay * (1 + Math.log1p(entry.count))
}

export const useResourceFrecencyStore = create<ResourceFrecencyStore>()(
  persist(
    (set, get) => ({
      byEndpoint: {},
      recordVisit: (endpoint, resourceId) => {
        if (!endpoint || !resourceId) return
        const current = get().byEndpoint[endpoint] ?? {}
        const prev = current[resourceId]
        const nextEntry: ResourceFrecencyEntry = {
          count: (prev?.count ?? 0) + 1,
          lastUsedAt: Date.now(),
        }
        const merged: Record<string, ResourceFrecencyEntry> = {
          ...current,
          [resourceId]: nextEntry,
        }
        const keys = Object.keys(merged)
        if (keys.length > MAX_ENTRIES_PER_ENDPOINT) {
          const now = Date.now()
          const kept = keys
            .sort((a, b) => scoreResourceFrecency(merged[b], now) - scoreResourceFrecency(merged[a], now))
            .slice(0, MAX_ENTRIES_PER_ENDPOINT)
          const pruned: Record<string, ResourceFrecencyEntry> = {}
          for (const key of kept) pruned[key] = merged[key]!
          set(state => ({ byEndpoint: { ...state.byEndpoint, [endpoint]: pruned } }))
          return
        }
        set(state => ({ byEndpoint: { ...state.byEndpoint, [endpoint]: merged } }))
      },
    }),
    {
      name: 'loom-studio-resource-frecency',
      storage: createJSONStorage(() => safeLocalStorage),
    },
  ),
)
