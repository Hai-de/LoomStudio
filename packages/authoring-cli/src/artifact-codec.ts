import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { authoringResourceSchema, type AuthoringResource } from '@loom-studio/shared'
import { loadResourceAuthoring, writeResourceAuthoring } from './resource-authoring.js'

const maximumArtifactBytes = 16 * 1024 * 1024

export type CompiledPromptResourceArtifact = Omit<
  AuthoringResource,
  'id' | 'format' | 'schemaVersion' | 'loreMounts' | 'toolMounts'
> & {
  format: 'loom.promptResource'
  schemaVersion: 2
}

export type CompilePromptResourceResult = {
  artifact: CompiledPromptResourceArtifact
  resource: AuthoringResource
  omittedMounts?: {
    loreMounts?: number
    toolMounts?: number
  }
}

export type UnpackPromptResourceOptions = {
  id?: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Compile a validated multi-file authoring resource into a standalone single-file v2 JSON artifact. */
export function compilePromptResourceArtifact(input: AuthoringResource): CompiledPromptResourceArtifact {
  const resource = authoringResourceSchema.parse(input)
  const { id: _id, format: _format, schemaVersion: _schemaVersion, loreMounts: _loreMounts, toolMounts: _toolMounts, ...fields } = resource
  return {
    format: 'loom.promptResource',
    schemaVersion: 2,
    ...fields,
  }
}

/** Convert a standalone single-file loom.promptResource v2 JSON artifact into an editable authoring resource. */
export function unpackPromptResourceArtifact(input: unknown, options: UnpackPromptResourceOptions = {}): AuthoringResource {
  if (!isPlainObject(input)) throw new Error('Prompt Resource artifact must be a JSON object')
  if (input.format !== 'loom.promptResource') throw new Error(`Unsupported Prompt Resource artifact format: ${String(input.format)}`)
  if (input.schemaVersion !== 2) throw new Error(`Unsupported Prompt Resource artifact schemaVersion: ${String(input.schemaVersion)}`)
  if (input.resourceKind !== 'preset' && input.resourceKind !== 'lore') {
    throw new Error(`Unsupported Prompt Resource kind for authoring unpack: ${String(input.resourceKind)}`)
  }
  if (!isPlainObject(input.rootNode) || typeof input.rootNode.id !== 'string' || !input.rootNode.id.trim()) {
    throw new Error('Prompt Resource artifact rootNode.id must be a non-empty string')
  }

  if (input.scriptAttachments !== undefined) {
    if (!Array.isArray(input.scriptAttachments) || input.scriptAttachments.length > 0) {
      throw new Error('Prompt Resource artifact contains scriptAttachments, which cannot be unpacked losslessly into a plain authoring directory')
    }
  }
  if (input.textTransformRules !== undefined) {
    if (!Array.isArray(input.textTransformRules) || input.textTransformRules.length > 0) {
      throw new Error('Prompt Resource artifact contains textTransformRules, which cannot be unpacked losslessly into a plain authoring directory')
    }
  }
  if (input.defaultToolsEnabled !== undefined) {
    throw new Error('Prompt Resource artifact contains defaultToolsEnabled, which is not yet represented in multi-file authoring')
  }

  let metadata: AuthoringResource['metadata']
  if (input.metadata !== undefined) {
    if (!isPlainObject(input.metadata)) throw new Error('Prompt Resource artifact metadata must be an object')
    const { icon, ...restMetadata } = input.metadata
    if (Object.keys(restMetadata).length > 0) {
      throw new Error(`Unsupported Prompt Resource metadata fields for authoring unpack: ${Object.keys(restMetadata).join(', ')}`)
    }
    if (icon !== undefined) {
      if (!isPlainObject(icon)) throw new Error('Prompt Resource artifact metadata.icon must be an object')
      const { target: _target, ...authoringIcon } = icon
      metadata = { icon: authoringIcon as NonNullable<AuthoringResource['metadata']>['icon'] }
    } else {
      metadata = {}
    }
  }

  const id = options.id?.trim() || input.rootNode.id
  const candidate: Record<string, unknown> = {
    format: 'loom.resource.authoring',
    schemaVersion: 1,
    id,
    resourceKind: input.resourceKind,
    rootNode: input.rootNode,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(input.macros !== undefined ? { macros: input.macros } : {}),
    ...(input.macroOptions !== undefined ? { macroOptions: input.macroOptions } : {}),
    ...(input.macroDefaultLabels !== undefined ? { macroDefaultLabels: input.macroDefaultLabels } : {}),
    ...(input.useCardLore !== undefined ? { useCardLore: input.useCardLore } : {}),
    ...(input.useGlobalLore !== undefined ? { useGlobalLore: input.useGlobalLore } : {}),
    ...(input.useCardText !== undefined ? { useCardText: input.useCardText } : {}),
    ...(input.useGlobalText !== undefined ? { useGlobalText: input.useGlobalText } : {}),
  }

  return authoringResourceSchema.parse(candidate)
}

export async function buildPromptResourceFile(sourceDirectory: string, outputFile: string): Promise<CompilePromptResourceResult> {
  const resource = await loadResourceAuthoring(sourceDirectory)
  const artifact = compilePromptResourceArtifact(resource)

  try {
    const existing = await lstat(outputFile)
    if (existing.isSymbolicLink() || existing.isDirectory()) {
      throw new Error(`Build output must be an ordinary file path: ${outputFile}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  await mkdir(dirname(outputFile), { recursive: true })
  const tempFile = `${outputFile}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tempFile, JSON.stringify(artifact, null, 2) + '\n', 'utf8')
  await rename(tempFile, outputFile)

  const omittedMounts = {
    ...(resource.loreMounts?.length ? { loreMounts: resource.loreMounts.length } : {}),
    ...(resource.toolMounts?.length ? { toolMounts: resource.toolMounts.length } : {}),
  }

  return {
    artifact,
    resource,
    ...(Object.keys(omittedMounts).length ? { omittedMounts } : {}),
  }
}

export async function unpackPromptResourceFile(
  inputFile: string,
  outputDirectory: string,
  options: UnpackPromptResourceOptions = {},
): Promise<AuthoringResource> {
  const info = await lstat(inputFile)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`Unpack input must be an ordinary JSON file: ${inputFile}`)
  if (info.size > maximumArtifactBytes) throw new Error(`Unpack input exceeds ${maximumArtifactBytes} bytes: ${inputFile}`)
  const raw = await readFile(inputFile, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`${inputFile}: Invalid JSON (${error instanceof Error ? error.message : String(error)})`, { cause: error })
  }
  const resource = unpackPromptResourceArtifact(parsed, options)
  await writeResourceAuthoring(outputDirectory, resource)
  return resource
}
