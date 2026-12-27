// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedExtensionPackage } from '../../../../apps/studio-client/src/entities/extension.js'
import { loadStyleSheet, type PreparedStyle } from '../../../../apps/studio-client/src/features/themes/model/style-loader.js'
import { loadCompiledIconPack } from '../../../../apps/studio-client/src/features/themes/model/icon-pack-catalog.js'
import { useThemeStore } from '../../../../apps/studio-client/src/features/themes/model/theme-store.js'
import { useThemeRuntime } from '../../../../apps/studio-client/src/features/themes/model/use-theme-runtime.js'

vi.mock('../../../../apps/studio-client/src/features/themes/model/style-loader.js', () => ({ loadStyleSheet: vi.fn() }))
vi.mock('../../../../apps/studio-client/src/features/themes/model/icon-pack-catalog.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../apps/studio-client/src/features/themes/model/icon-pack-catalog.js')>(
    '../../../../apps/studio-client/src/features/themes/model/icon-pack-catalog.js',
  )
  return { ...actual, loadCompiledIconPack: vi.fn() }
})

function makeSheet(url: string): PreparedStyle {
  const element = document.createElement('style')
  element.dataset.testSheet = url
  element.media = 'not all'
  document.head.append(element)
  return {
    activate: () => { element.media = 'all' },
    deactivate: () => { element.media = 'not all' },
    dispose: () => { element.remove() },
  }
}

function makeThemePackage(): ManagedExtensionPackage {
  return {
    packageId: 'official.themes',
    displayName: '官方主题',
    version: '1.0.0',
    available: true,
    modules: [],
    resources: {
      themes: [{ id: 'catppuccin', label: 'Catppuccin Mocha', css: 'catppuccin.css' }],
      styles: [{ id: 'amber-accent', label: '琥珀强调色', css: 'amber.css' }],
      iconPacks: [{ id: 'catppuccin-icons', label: 'Catppuccin Mocha', source: 'icons.json' }],
    },
  } as unknown as ManagedExtensionPackage
}

describe('useThemeRuntime catalog failure resilience', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.mocked(loadStyleSheet).mockReset().mockImplementation(async url => makeSheet(url))
    vi.mocked(loadCompiledIconPack).mockReset().mockResolvedValue({
      key: 'official.themes/catppuccin-icons',
      resolveIcon: () => undefined,
    } as never)
    useThemeStore.setState({
      selection: {
        theme: 'official.themes/catppuccin',
        enhancements: ['official.themes/amber-accent'],
        cssOnly: [],
      },
      overrides: {},
      customCss: '',
      iconPack: 'official.themes/catppuccin-icons',
      loreRootCharacterAvatar: true,
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.head.replaceChildren()
  })

  it('releases startupReady without wiping saved theme, enhancements, or iconPack when initial catalog fetch fails', async () => {
    let latest: ReturnType<typeof useThemeRuntime> | undefined
    function Harness(props: { packages: readonly ManagedExtensionPackage[]; ready: boolean; catalogFailed?: boolean }) {
      latest = useThemeRuntime({
        packages: props.packages,
        ready: props.ready,
        catalogFailed: props.catalogFailed,
        authorize: async () => undefined,
      })
      return null
    }

    // 1. Backend is restarting: packages=[], ready=false, catalogFailed=true
    await act(async () => {
      root.render(createElement(Harness, { packages: [], ready: false, catalogFailed: true }))
    })

    expect(latest?.startupReady).toBe(true)
    expect(useThemeStore.getState().selection).toEqual({
      theme: 'official.themes/catppuccin',
      enhancements: ['official.themes/amber-accent'],
      cssOnly: [],
    })
    expect(useThemeStore.getState().iconPack).toBe('official.themes/catppuccin-icons')

    // 2. Backend recovers: real packages arrive with ready=true, catalogFailed=false
    await act(async () => {
      root.render(createElement(Harness, { packages: [makeThemePackage()], ready: true, catalogFailed: false }))
    })

    expect(useThemeStore.getState().selection).toEqual({
      theme: 'official.themes/catppuccin',
      enhancements: ['official.themes/amber-accent'],
      cssOnly: [],
    })
    expect(useThemeStore.getState().iconPack).toBe('official.themes/catppuccin-icons')
    expect(vi.mocked(loadStyleSheet)).toHaveBeenCalled()
    expect(vi.mocked(loadCompiledIconPack)).toHaveBeenCalled()
  })
})
