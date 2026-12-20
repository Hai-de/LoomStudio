import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AuthoringResource } from '@loom-studio/shared'
import { parseExtensionManifest } from '@loom-studio/kernel/extension-host'
import {
  isPng,
  isZip,
  readPackagePngArchive,
  unwrapPackageBytes,
  wrapPackagePng,
  wrapPackageZip,
  type PackageCarrierKind,
} from '@loom-studio/kernel/platform'
import { loadResourceAuthoring, writeResourceAuthoring } from './resource-authoring.js'
import {
  compilePromptResourceArtifact,
  unpackPromptResourceArtifact,
  type CompiledPromptResourceArtifact,
} from './artifact-codec.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const maxUnifiedPackageBytes = 256 * 1024 * 1024
const maxUnifiedPackageEntries = 10_000

export type PackPromptResourceV3Options = {
  id?: string
  version?: string
  displayName?: string
  coverPng?: Uint8Array
}

export type PackPromptResourceV3Result = {
  packageId: string
  version: string
  displayName: string
  kind: 'preset' | 'extension'
  carrier: PackageCarrierKind
  contributionId: string
  resource: AuthoringResource
  artifact: CompiledPromptResourceArtifact
  omittedMounts?: {
    loreMounts?: number
    toolMounts?: number
  }
}

export type UnpackUnifiedPackageV3Options = {
  id?: string
  resourceContributionId?: string
}

export type UnpackUnifiedPackageV3Result = {
  packageId: string
  version: string
  kind: 'card' | 'preset' | 'extension'
  carrier: PackageCarrierKind
  contributionId: string
  resource: AuthoringResource
}

function sanitizePackageId(raw: string, prefix: 'preset' | 'lore'): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return `${prefix}.${cleaned || 'unnamed'}`
}

function sanitizeContributionId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  return cleaned || fallback
}

export function isUnifiedPackageCarrierBytes(bytes: Uint8Array): boolean {
  if (isZip(bytes)) return true
  if (isPng(bytes)) return Boolean(readPackagePngArchive(bytes))
  return false
}

/**
 * Compile a multi-file Preset or Lore authoring directory into a standard manifestVersion 3
 * unified package (ZIP or PNG carrier when `coverPng` is provided).
 */
export async function packPromptResourcePackageV3(
  sourceDirectory: string,
  outputFile: string,
  options: PackPromptResourceV3Options = {},
): Promise<PackPromptResourceV3Result> {
  const resource = await loadResourceAuthoring(sourceDirectory)
  const artifact = compilePromptResourceArtifact(resource)

  const kind: 'preset' | 'extension' = resource.resourceKind === 'preset' ? 'preset' : 'extension'
  const packageId = options.id?.trim() || sanitizePackageId(resource.id, resource.resourceKind)
  const version = options.version?.trim() || '1.0.0'
  const displayName = options.displayName?.trim() || resource.rootNode.label.trim() || packageId
  const contributionId = sanitizeContributionId(resource.id, resource.resourceKind)
  const sourceFile = `${resource.resourceKind}.json`

  const rawManifest = {
    manifestVersion: 3 as const,
    kind,
    id: packageId,
    version,
    displayName,
    engines: { studio: '*' },
    contributes: {
      promptResources: [
        {
          id: contributionId,
          resourceKind: resource.resourceKind,
          source: sourceFile,
        },
      ],
    },
    modules: [],
  }
  const manifest = parseExtensionManifest(rawManifest)

  const files: Record<string, Uint8Array> = {
    'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2) + '\n'),
    [sourceFile]: encoder.encode(JSON.stringify(artifact, null, 2) + '\n'),
  }

  let carrier: PackageCarrierKind = 'zip'
  let payload: Uint8Array
  if (options.coverPng) {
    if (!isPng(options.coverPng)) {
      throw new Error('Cover image must be a valid PNG file')
    }
    payload = wrapPackagePng(options.coverPng, files)
    carrier = 'png-itxt'
  } else {
    payload = wrapPackageZip(files)
  }

  try {
    const existing = await lstat(outputFile)
    if (existing.isSymbolicLink() || existing.isDirectory()) {
      throw new Error(`Pack output must be an ordinary file path: ${outputFile}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  await mkdir(dirname(outputFile), { recursive: true })
  const tempFile = `${outputFile}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tempFile, payload)
  await rename(tempFile, outputFile)

  const omittedMounts = {
    ...(resource.loreMounts?.length ? { loreMounts: resource.loreMounts.length } : {}),
    ...(resource.toolMounts?.length ? { toolMounts: resource.toolMounts.length } : {}),
  }

  return {
    packageId: manifest.id,
    version: manifest.version,
    displayName: manifest.displayName,
    kind,
    carrier,
    contributionId,
    resource,
    artifact,
    ...(Object.keys(omittedMounts).length ? { omittedMounts } : {}),
  }
}

/**
 * Unwrap a manifestVersion 3 unified package (ZIP or PNG carrier) and unpack its primary
 * (or selected) Preset/Lore promptResource v2 JSON into an empty multi-file authoring directory.
 */
export async function unpackUnifiedPackageV3File(
  inputFile: string,
  outputDirectory: string,
  options: UnpackUnifiedPackageV3Options = {},
): Promise<UnpackUnifiedPackageV3Result> {
  const info = await lstat(inputFile)
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Unpack input must be an ordinary package file: ${inputFile}`)
  }
  if (info.size > maxUnifiedPackageBytes) {
    throw new Error(`Unpack input exceeds ${maxUnifiedPackageBytes} bytes: ${inputFile}`)
  }

  const bytes = await readFile(inputFile)
  if (!isUnifiedPackageCarrierBytes(bytes)) {
    throw new Error(`Unsupported package file; expected a v3 ZIP or PNG package: ${inputFile}`)
  }

  const unwrapped = await unwrapPackageBytes(bytes, {
    maxEntryCount: maxUnifiedPackageEntries,
    maxEntryBytes: maxUnifiedPackageBytes,
    maxBundleBytes: maxUnifiedPackageBytes,
    label: 'Loom Package',
  })

  const manifestBytes = unwrapped.files.get('manifest.json')
  if (!manifestBytes) {
    throw new Error(`Unified package is missing manifest.json: ${inputFile}`)
  }

  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(decoder.decode(manifestBytes))
  } catch (error) {
    throw new Error(`${inputFile}: Invalid manifest.json (${error instanceof Error ? error.message : String(error)})`, { cause: error })
  }
  const manifest = parseExtensionManifest(rawManifest)
  const contributions = manifest.contributes?.promptResources ?? []
  if (contributions.length === 0) {
    throw new Error(`Unified package ${manifest.id} does not declare any promptResources to unpack`)
  }

  const selected = options.resourceContributionId
    ? contributions.find(item => item.id === options.resourceContributionId)
    : contributions.find(item => item.resourceKind === 'preset') ?? contributions[0]
  if (!selected) {
    throw new Error(`Prompt Resource contribution not found in package ${manifest.id}: ${options.resourceContributionId}`)
  }

  const normalizedSource = selected.source.replace(/^\.\//, '')
  const resourceBytes = unwrapped.files.get(normalizedSource)
  if (!resourceBytes) {
    throw new Error(`Unified package ${manifest.id} is missing ${selected.source}`)
  }

  let parsedArtifact: unknown
  try {
    parsedArtifact = JSON.parse(decoder.decode(resourceBytes))
  } catch (error) {
    throw new Error(`${selected.source}: Invalid JSON (${error instanceof Error ? error.message : String(error)})`, { cause: error })
  }

  const resource = unpackPromptResourceArtifact(parsedArtifact, {
    id: options.id ?? selected.id,
  })
  await writeResourceAuthoring(outputDirectory, resource)

  return {
    packageId: manifest.id,
    version: manifest.version,
    kind: manifest.kind ?? 'extension',
    carrier: unwrapped.carrier,
    contributionId: selected.id,
    resource,
  }
}
