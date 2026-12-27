import { describe, expect, it } from 'vitest'
import type { IconPackDefinition } from '@loom-studio/extension-sdk'
import {
  compileIconPack,
  normalizeTreeFolderName,
  resolveIconPackUrl,
} from '../../../apps/studio-client/src/shared/ui/file-tree/file-tree-icon-pack.js'

const sampleDefinition: IconPackDefinition = {
  schemaVersion: 1,
  defaults: {
    folder: { closed: 'svg/folder.svg', open: 'svg/folder__open.svg' },
    file: 'svg/file.svg',
  },
  folders: {
    exact: {
      '/workspace': { closed: 'svg/folder_root.svg', open: 'svg/folder_root__open.svg' },
      characters: { closed: 'svg/folder_client.svg', open: 'svg/folder_client__open.svg' },
      '角色': { closed: 'svg/folder_client.svg', open: 'svg/folder_client__open.svg' },
    },
    keywords: [
      { keywords: ['剧情', 'plot'], closed: 'svg/folder_event.svg', open: 'svg/folder_event__open.svg' },
      { keywords: ['概览', 'doc'], closed: 'svg/folder_docs.svg', open: 'svg/folder_docs__open.svg' },
    ],
  },
  files: {
    exact: { 'memory.md': 'svg/readme.svg' },
    extensions: { json: 'svg/json.svg', md: 'svg/markdown.svg' },
  },
}

const compiled = compileIconPack(
  'official.catppuccin-icons/catppuccin-mocha',
  sampleDefinition,
  path => `/ext/${path}`,
)

describe('file-tree icon pack normalization and matching', () => {
  it('normalizes numeric, bracketed, and emoji folder prefixes cleanly', () => {
    expect(normalizeTreeFolderName('010-平台概览')).toBe('平台概览')
    expect(normalizeTreeFolderName('01_Characters')).toBe('characters')
    expect(normalizeTreeFolderName('【核心】角色')).toBe('角色')
    expect(normalizeTreeFolderName('【角色】')).toBe('角色')
    expect(normalizeTreeFolderName('🎭 角色设定')).toBe('角色设定')
    expect(normalizeTreeFolderName('02-【主线】剧情大纲')).toBe('剧情大纲')
  })

  it('matches folders in exact -> keywords -> default order with open/closed states', () => {
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '01_Characters' }, false, 'lore')).toBe('/ext/svg/folder_client.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '【核心】角色' }, true, 'lore')).toBe('/ext/svg/folder_client__open.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '010-平台概览' }, false, 'lore')).toBe('/ext/svg/folder_docs.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '未分类目录' }, false, 'lore')).toBe('/ext/svg/folder.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '未分类目录' }, true, 'lore')).toBe('/ext/svg/folder__open.svg')
  })

  it('protects entry icons in lore domain while replacing file icons in workspace domain', () => {
    expect(resolveIconPackUrl(compiled, { kind: 'entry', label: 'MEMORY.md' }, false, 'lore')).toBeUndefined()
    expect(resolveIconPackUrl(compiled, { kind: 'file', label: 'MEMORY.md' }, false, 'workspace')).toBe('/ext/svg/readme.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'file', label: 'config.JSON' }, false, 'workspace')).toBe('/ext/svg/json.svg')
    expect(resolveIconPackUrl(compiled, { kind: 'file', label: 'unknown.bin' }, false, 'workspace')).toBe('/ext/svg/file.svg')
  })

  it('exempts lore-root and preset-root nodes from folder icon pack matching', () => {
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '与妹妹同居的异世界生活!', category: 'lore-root' }, false, 'lore')).toBeUndefined()
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '剧情预设', category: 'preset-root' }, false, 'lore')).toBeUndefined()
  })

  it('falls back silently to undefined when an icon URL previously failed to load', () => {
    const failed = new Set(['/ext/svg/folder_client.svg'])
    expect(resolveIconPackUrl(compiled, { kind: 'folder', label: '角色' }, false, 'lore', failed)).toBeUndefined()
  })
})
