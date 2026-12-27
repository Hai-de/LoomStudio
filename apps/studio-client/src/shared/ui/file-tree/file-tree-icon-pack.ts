import type { IconPackDefinition, IconPackFolderIcon } from '@loom-studio/extension-sdk'
import { create } from 'zustand'
import type { FileTreeNode } from './file-tree-model.js'

export type FileTreeIconDomain = 'lore' | 'workspace' | 'generic'

type CompiledFolderIcon = {
  closed: string
  open?: string
}

type CompiledFolderRule = {
  keywords: string[]
  closed: string
  open?: string
}

export type CompiledIconPack = {
  key: string
  defaults?: {
    folder?: CompiledFolderIcon
    file?: string
  }
  folders: {
    exact: Map<string, CompiledFolderIcon>
    keywords: CompiledFolderRule[]
  }
  files: {
    exact: Map<string, string>
    extensions: Map<string, string>
  }
}

type FileTreeIconPackState = {
  activePack: CompiledIconPack | null
  failedUrls: ReadonlySet<string>
  setActivePack(pack: CompiledIconPack | null): void
  markUrlFailed(url: string): void
}

export const useFileTreeIconPackStore = create<FileTreeIconPackState>(set => ({
  activePack: null,
  failedUrls: new Set<string>(),
  setActivePack: activePack => set({ activePack, failedUrls: new Set<string>() }),
  markUrlFailed: url => set(state => {
    if (state.failedUrls.has(url)) return state
    const next = new Set(state.failedUrls)
    next.add(url)
    return { failedUrls: next }
  }),
}))

/**
 * Normalizes a folder label for deterministic icon matching:
 * strips leading emoji/pictographs, numeric ordering prefixes (`010-`, `01_`, `1.`),
 * and bracketed prefixes (`【核心】角色` -> `角色`), while unwrapping standalone
 * bracketed labels (`【角色】` -> `角色`).
 */
export function normalizeTreeFolderName(raw: string): string {
  let value = raw.trim().toLowerCase()
  for (let i = 0; i < 4 && value; i++) {
    const before = value
    // Strip leading pictographs / variation selectors / whitespace
    value = value.replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\s]+/u, '').trim()
    // Strip leading numeric ordering prefix (e.g., "010-平台概览", "01_characters", "2. lore")
    const withoutIndex = value.replace(/^\d+\s*[-_.\s、·:]+\s*/, '').trim()
    if (withoutIndex) value = withoutIndex
    // Strip leading bracketed tag if text follows; otherwise unwrap the bracketed text itself
    const bracketMatch = value.match(/^(?:【([^】]+)】|\[([^\]]+)\]|\(([^)]+)\)|《([^》]+)》)\s*(.*)$/)
    if (bracketMatch) {
      const inner = (bracketMatch[1] ?? bracketMatch[2] ?? bracketMatch[3] ?? bracketMatch[4] ?? '').trim()
      const rest = (bracketMatch[5] ?? '').trim()
      value = rest || inner
    }
    if (value === before) break
  }
  return value
}

export function compileIconPack(
  key: string,
  definition: IconPackDefinition,
  resolveUrl: (relativePath: string) => string,
): CompiledIconPack {
  const resolveFolder = (icon: IconPackFolderIcon): CompiledFolderIcon => ({
    closed: resolveUrl(icon.closed),
    ...(icon.open ? { open: resolveUrl(icon.open) } : {}),
  })

  const exactFolders = new Map<string, CompiledFolderIcon>()
  for (const [name, icon] of Object.entries(definition.folders?.exact ?? {})) {
    const normalizedKey = name.trim().toLowerCase()
    if (normalizedKey) exactFolders.set(normalizedKey, resolveFolder(icon))
  }

  const keywordFolders: CompiledFolderRule[] = []
  for (const rule of definition.folders?.keywords ?? []) {
    const keywords = rule.keywords.map(word => word.trim().toLowerCase()).filter(Boolean)
    if (!keywords.length) continue
    keywordFolders.push({
      keywords,
      closed: resolveUrl(rule.closed),
      ...(rule.open ? { open: resolveUrl(rule.open) } : {}),
    })
  }

  const exactFiles = new Map<string, string>()
  for (const [name, icon] of Object.entries(definition.files?.exact ?? {})) {
    const normalizedKey = name.trim().toLowerCase()
    if (normalizedKey) exactFiles.set(normalizedKey, resolveUrl(icon))
  }

  const extensionFiles = new Map<string, string>()
  for (const [ext, icon] of Object.entries(definition.files?.extensions ?? {})) {
    const normalizedExt = ext.trim().toLowerCase().replace(/^\./, '')
    if (normalizedExt) extensionFiles.set(normalizedExt, resolveUrl(icon))
  }

  return {
    key,
    defaults: definition.defaults ? {
      ...(definition.defaults.folder ? { folder: resolveFolder(definition.defaults.folder) } : {}),
      ...(definition.defaults.file ? { file: resolveUrl(definition.defaults.file) } : {}),
    } : undefined,
    folders: { exact: exactFolders, keywords: keywordFolders },
    files: { exact: exactFiles, extensions: extensionFiles },
  }
}

export function resolveIconPackUrl(
  pack: CompiledIconPack | null,
  node: Pick<FileTreeNode, 'kind' | 'label' | 'category'>,
  expanded: boolean,
  domain: FileTreeIconDomain,
  failedUrls?: ReadonlySet<string>,
): string | undefined {
  if (!pack) return undefined
  if (node.category === 'lore-root' || node.category === 'preset-root') return undefined

  let url: string | undefined
  if (node.kind === 'folder') {
    const rawLower = node.label.trim().toLowerCase()
    const normalized = normalizeTreeFolderName(node.label)
    let matched = pack.folders.exact.get(rawLower) ?? (normalized ? pack.folders.exact.get(normalized) : undefined)
    if (!matched) {
      const target = normalized || rawLower
      if (target) {
        for (const rule of pack.folders.keywords) {
          if (rule.keywords.some(keyword => target.includes(keyword))) {
            matched = rule
            break
          }
        }
      }
    }
    matched ??= pack.defaults?.folder
    if (matched) url = expanded && matched.open ? matched.open : matched.closed
  } else if (domain === 'workspace') {
    const rawLower = node.label.trim().toLowerCase()
    url = pack.files.exact.get(rawLower)
    if (!url) {
      const lastDot = rawLower.lastIndexOf('.')
      if (lastDot > 0 && lastDot < rawLower.length - 1) {
        const ext = rawLower.slice(lastDot + 1)
        url = pack.files.extensions.get(ext)
      }
    }
    url ??= pack.defaults?.file
  }

  if (!url || failedUrls?.has(url)) return undefined
  return url
}
