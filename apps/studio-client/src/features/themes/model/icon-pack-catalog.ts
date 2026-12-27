import type { ExtensionIconPackContribution, IconPackDefinition } from '@loom-studio/extension-sdk'
import type { ManagedExtensionPackage } from '../../../entities/extension.js'
import { createSessionFetch } from '../../../shared/api/session-fetch.js'
import { compileIconPack, type CompiledIconPack } from '../../../shared/ui/file-tree/file-tree-icon-pack.js'

export type IconPackEntry = {
  key: string
  packageId: string
  packageLabel: string
  version: string
  available: boolean
  definition: ExtensionIconPackContribution
  sourceUrl: string
  previewUrls: string[]
  resolveAssetUrl(relativePath: string): string
}

function encodePackageFileUrl(packageId: string, version: string, relativePath: string): string {
  const normalized = relativePath.replace(/^\.\//, '')
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/')
  return `/extensions/${encodeURIComponent(packageId)}/${encodeURIComponent(version)}/files/${encodedPath}`
}

function joinPackRelativePath(sourcePath: string, assetPath: string): string {
  const cleanSource = sourcePath.replace(/^\.\//, '')
  const slashIndex = cleanSource.lastIndexOf('/')
  const baseDir = slashIndex >= 0 ? cleanSource.slice(0, slashIndex) : ''
  const cleanAsset = assetPath.replace(/^\.\//, '')
  return baseDir ? `${baseDir}/${cleanAsset}` : cleanAsset
}

export function readIconPackCatalog(packages: readonly ManagedExtensionPackage[]): IconPackEntry[] {
  return packages
    .filter(pkg => pkg.target?.kind !== 'card' && pkg.participation !== 'timeline')
    .flatMap(pkg => {
      const version = pkg.fileRevision ?? pkg.version
      return (pkg.resources?.iconPacks ?? []).map(definition => ({
        key: `${pkg.packageId}/${definition.id}`,
        packageId: pkg.packageId,
        packageLabel: pkg.displayName,
        version,
        available: pkg.available,
        definition,
        sourceUrl: encodePackageFileUrl(pkg.packageId, version, definition.source),
        previewUrls: (definition.previewIcons ?? []).map(path => encodePackageFileUrl(pkg.packageId, version, path)),
        resolveAssetUrl: (relativePath: string) =>
          encodePackageFileUrl(pkg.packageId, version, joinPackRelativePath(definition.source, relativePath)),
      }))
    })
}

const sessionFetch = createSessionFetch()
const compiledPackCache = new Map<string, CompiledIconPack>()

export async function loadCompiledIconPack(entry: IconPackEntry, signal: AbortSignal): Promise<CompiledIconPack> {
  const cached = compiledPackCache.get(entry.sourceUrl)
  if (cached) return cached
  const response = await sessionFetch(entry.sourceUrl, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const definition = await response.json() as IconPackDefinition
  if (!definition || typeof definition !== 'object' || definition.schemaVersion !== 1) {
    throw new Error(`Invalid icon pack definition: ${entry.key}`)
  }
  const compiled = compileIconPack(entry.key, definition, entry.resolveAssetUrl)
  compiledPackCache.set(entry.sourceUrl, compiled)
  return compiled
}
