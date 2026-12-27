import type { ThemeTransitionOrigin } from './theme-transition.js'
import type { StyleParameterValue } from '@loom-studio/extension-sdk'
import type { IconPackEntry } from './icon-pack-catalog.js'
import type { ThemeEntry } from './theme-catalog.js'
import type { ThemeSelection } from './theme-store.js'

export type ThemeController = {
  entries: readonly ThemeEntry[]
  selection: ThemeSelection
  iconPacks: readonly IconPackEntry[]
  iconPack: string | null
  loreRootCharacterAvatar: boolean
  busy: boolean
  error?: string
  apply(selection: ThemeSelection, origin?: ThemeTransitionOrigin): Promise<void>
  selectIconPack(key: string | null): void
  setLoreRootCharacterAvatar(enabled: boolean): void
  authorize(entry: ThemeEntry): Promise<void>
  setParameter(entry: ThemeEntry, id: string, value: StyleParameterValue | undefined): Promise<void>
  reset(): void
}
