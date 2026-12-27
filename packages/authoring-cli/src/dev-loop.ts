import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { watch } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AuthoringResource } from '@loom-studio/shared'
import { compileCardAuthoringDirectory } from './card-authoring.js'
import { AuthoringCliError, EXIT_CODE, ValidationCliError } from './errors.js'
import { isCardProjectDirectory } from './package-v3.js'
import { loadResourceAuthoring } from './resource-authoring.js'
import { checkSimpleStateFile } from './state-authoring.js'
import type { StudioRpcClient } from './studio-client.js'

export type DevTargetKind = 'card' | 'resource' | 'extension'

export type DevResourceBinding = {
  directory: string
  resourceId: string
  version: number
  digest: string
}

export type DevExtensionTarget = {
  packageId: string
  moduleIds: string[]
  manifestPath?: string
  manifestSha256?: string
  target?: { kind: 'global' } | { kind: 'card'; cardId: string }
}

export type DevTargetBinding = {
  schemaVersion: 1
  endpoint: string
  token?: string
  targetKind: DevTargetKind
  devCardId?: string
  resources?: DevResourceBinding[]
  extension?: DevExtensionTarget
  updatedAt: string
}

export type ExtensionChangeClassification = {
  kind: 'js-only' | 'manifest-changed' | 'no-manifest'
  manifestPath?: string
  manifestSha256?: string
  previousManifestSha256?: string
  requiresRestartOrRediscover: boolean
  message?: string
}

export type DevPushResult = {
  ok: boolean
  projectDir: string
  targetKind: DevTargetKind
  endpoint: string
  devCardId?: string
  preservedSessionState: true
  updatedCard?: {
    cardId: string
    version?: number
    updatedMedia: Array<'avatar' | 'background'>
  }
  appliedResources: Array<{ resourceId: string; version: number; digest: string }>
  refreshedScriptMounts: string[]
  reloadedModules: Array<{ packageId: string; moduleId: string }>
  extensionChange?: ExtensionChangeClassification
  requiresRestartOrRediscover: boolean
  warnings: string[]
}

export type DevLoopBackend = {
  readonly endpoint: string
  getCard?(cardId: string): Promise<{ card: { id: string; version?: number; name?: string; media?: { avatarAssetId?: string; coverAssetId?: string } } }>
  updateCard?(input: Record<string, unknown>): Promise<{ card: { id: string; version?: number; name?: string; media?: { avatarAssetId?: string; coverAssetId?: string } } }>
  uploadImageAsset?(bytes: Uint8Array, contentType: string, label?: string): Promise<{ asset: { id: string } }>
  applyResourceAuthoring(input: {
    resources: Array<{
      resource: AuthoringResource
      expectedVersion?: number
      expectedDigest?: string
      create?: true
    }>
  }): Promise<{
    resources: Array<{ resource: AuthoringResource; version: number; digest: string }>
  }>
  listLoomScriptMounts(input?: Record<string, unknown>): Promise<unknown>
  refreshLoomScriptMount(input: Record<string, unknown>): Promise<unknown>
  reloadExtensionModule(input: {
    packageId: string
    moduleId: string
    target?: { kind: 'global' } | { kind: 'card'; cardId: string }
  }): Promise<unknown>
}

export function createStudioDevLoopBackend(client: StudioRpcClient): DevLoopBackend {
  return {
    endpoint: client.endpoint,
    getCard: cardId => client.cards.get(cardId),
    updateCard: input => client.cards.update(input),
    uploadImageAsset: (bytes, contentType, label) => client.assets.uploadImage(bytes, contentType, label),
    applyResourceAuthoring: input => client.application.applyResourceAuthoring(input),
    listLoomScriptMounts: input => client.application.listLoomScriptMounts(input),
    refreshLoomScriptMount: input => client.application.refreshLoomScriptMount(input),
    reloadExtensionModule: input => client.extensions.reloadModule(input),
  }
}

const DEV_CARD_MEDIA_TYPES: ReadonlyArray<{ ext: string; mime: string }> = [
  { ext: '.png', mime: 'image/png' },
  { ext: '.webp', mime: 'image/webp' },
  { ext: '.jpg', mime: 'image/jpeg' },
  { ext: '.jpeg', mime: 'image/jpeg' },
  { ext: '.gif', mime: 'image/gif' },
  { ext: '.avif', mime: 'image/avif' },
]

async function readLocalDevCardMedia(
  projectDir: string,
  stem: 'avatar' | 'background',
): Promise<{ bytes: Uint8Array; mime: string; fileName: string } | undefined> {
  for (const { ext, mime } of DEV_CARD_MEDIA_TYPES) {
    const fullPath = join(projectDir, 'assets', `${stem}${ext}`)
    try {
      const info = await lstat(fullPath)
      if (info.isFile()) {
        return { bytes: await readFile(fullPath), mime, fileName: `${stem}${ext}` }
      }
    } catch {
      // Ignore missing candidate
    }
  }
  return undefined
}

export function devTargetPath(projectDir: string): string {
  return join(resolve(projectDir), '.loom', 'dev-target.json')
}

export async function readDevTarget(projectDir: string): Promise<DevTargetBinding | undefined> {
  const filename = devTargetPath(projectDir)
  try {
    const raw = JSON.parse(await readFile(filename, 'utf8')) as DevTargetBinding
    if (!raw || raw.schemaVersion !== 1 || typeof raw.endpoint !== 'string' || !raw.targetKind) {
      throw new ValidationCliError(`Invalid dev target binding file: ${filename}`, 'dev.invalid_binding')
    }
    return raw
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function writeDevTarget(projectDir: string, binding: DevTargetBinding): Promise<string> {
  const resolved = resolve(projectDir)
  const dir = join(resolved, '.loom')
  const filename = devTargetPath(resolved)
  await mkdir(dir, { recursive: true })
  const payload = JSON.stringify({ ...binding, updatedAt: new Date().toISOString() }, null, 2) + '\n'
  await writeFile(`${filename}.tmp`, payload, { mode: 0o600 })
  await rename(`${filename}.tmp`, filename)
  return filename
}

export async function hashFileSha256(filePath: string): Promise<string | undefined> {
  try {
    const bytes = await readFile(filePath)
    return createHash('sha256').update(bytes).digest('hex')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function classifyExtensionChanges(
  projectDir: string,
  extension: DevExtensionTarget,
): Promise<ExtensionChangeClassification> {
  const manifestPath = resolve(projectDir, extension.manifestPath ?? 'manifest.json')
  const currentHash = await hashFileSha256(manifestPath)
  if (!currentHash) {
    return {
      kind: 'no-manifest',
      manifestPath,
      previousManifestSha256: extension.manifestSha256,
      requiresRestartOrRediscover: false,
    }
  }
  if (extension.manifestSha256 && extension.manifestSha256 !== currentHash) {
    return {
      kind: 'manifest-changed',
      manifestPath,
      manifestSha256: currentHash,
      previousManifestSha256: extension.manifestSha256,
      requiresRestartOrRediscover: true,
      message: `manifest.json hash changed (${extension.manifestSha256.slice(0, 8)} -> ${currentHash.slice(0, 8)}). Reloading JS modules alone is insufficient; reinstall/rediscover the extension package or restart the Studio dev server.`,
    }
  }
  return {
    kind: 'js-only',
    manifestPath,
    manifestSha256: currentHash,
    previousManifestSha256: extension.manifestSha256,
    requiresRestartOrRediscover: false,
  }
}

function extractScriptMountIds(raw: unknown, devCardId: string): string[] {
  const items = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { mounts?: unknown[] }).mounts))
      ? (raw as { mounts: unknown[] }).mounts
      : (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown[] }).items))
        ? (raw as { items: unknown[] }).items
        : []

  const ids: string[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const target = record.target && typeof record.target === 'object'
      ? (record.target as Record<string, unknown>)
      : undefined
    const ownerCardId = typeof target?.cardId === 'string'
      ? target.cardId
      : typeof record.cardId === 'string'
        ? record.cardId
        : (typeof record.ownerId === 'string' ? record.ownerId : undefined)
    // Strictly restrict refresh to the explicitly bound dev card
    if (ownerCardId && ownerCardId !== devCardId) continue
    const id = typeof record.mountId === 'string'
      ? record.mountId
      : (typeof record.id === 'string' ? record.id : undefined)
    if (id) ids.push(id)
  }
  return ids
}

export type PushDevOptions = {
  bindCard?: string
  bindExtension?: string
  moduleIds?: string[]
  manifestPath?: string
  acknowledgeManifestChange?: boolean
}

export async function pushDevTarget(
  backend: DevLoopBackend,
  projectDir: string,
  options: PushDevOptions = {},
): Promise<DevPushResult> {
  const resolvedDir = resolve(projectDir)
  let binding = await readDevTarget(resolvedDir)

  // Explicit binding initialization if requested via CLI flags
  if (!binding && (options.bindCard || options.bindExtension)) {
    const targetKind: DevTargetKind = options.bindExtension && !options.bindCard
      ? 'extension'
      : 'card'
    let extension: DevExtensionTarget | undefined
    if (options.bindExtension) {
      const manifestPath = options.manifestPath ?? 'manifest.json'
      const manifestSha256 = await hashFileSha256(resolve(resolvedDir, manifestPath))
      extension = {
        packageId: options.bindExtension,
        moduleIds: options.moduleIds ?? [],
        manifestPath,
        manifestSha256,
        target: options.bindCard ? { kind: 'card', cardId: options.bindCard } : { kind: 'global' },
      }
    }
    binding = {
      schemaVersion: 1,
      endpoint: backend.endpoint,
      targetKind,
      devCardId: options.bindCard,
      extension,
      updatedAt: new Date().toISOString(),
    }
    await writeDevTarget(resolvedDir, binding)
  }

  if (!binding) {
    throw new ValidationCliError(
      `Refusing to push without an explicit dev target binding (.loom/dev-target.json). Formal player cards are protected from silent overwrites. Pass --bind-card <devCardId> or --bind-extension <packageId> to bind a local dev target first.`,
      'dev.unbound_target',
    )
  }

  if (binding.endpoint !== backend.endpoint) {
    throw new ValidationCliError(
      `Dev target is bound to ${binding.endpoint}, not ${backend.endpoint}.`,
      'dev.endpoint_mismatch',
    )
  }

  const warnings: string[] = []
  const appliedResources: Array<{ resourceId: string; version: number; digest: string }> = []
  const refreshedScriptMounts: string[] = []
  const reloadedModules: Array<{ packageId: string; moduleId: string }> = []
  let updatedCard: DevPushResult['updatedCard']
  let extensionChange: ExtensionChangeClassification | undefined
  let requiresRestartOrRediscover = false

  // 0. Sync card profile, openings, macros, and local avatar/background media on the bound dev card
  if (binding.devCardId && backend.getCard && backend.updateCard && await isCardProjectDirectory(resolvedDir)) {
    const compiledCard = await compileCardAuthoringDirectory(resolvedDir)
    const current = await backend.getCard(binding.devCardId)
    const updatedMedia: Array<'avatar' | 'background'> = []
    let nextMedia = current.card.media ? { ...current.card.media } : undefined

    if (backend.uploadImageAsset) {
      const localAvatar = await readLocalDevCardMedia(resolvedDir, 'avatar')
      if (localAvatar) {
        const uploaded = await backend.uploadImageAsset(localAvatar.bytes, localAvatar.mime, localAvatar.fileName)
        nextMedia = { ...(nextMedia ?? {}), avatarAssetId: uploaded.asset.id }
        updatedMedia.push('avatar')
      }
      const localBackground = await readLocalDevCardMedia(resolvedDir, 'background')
      if (localBackground) {
        const uploaded = await backend.uploadImageAsset(localBackground.bytes, localBackground.mime, localBackground.fileName)
        nextMedia = { ...(nextMedia ?? {}), coverAssetId: uploaded.asset.id }
        updatedMedia.push('background')
      }
    }

    let compiledState: Awaited<ReturnType<typeof checkSimpleStateFile>> | undefined
    const stateCandidates = [
      join(resolvedDir, 'authoring', 'state', 'state.yaml'),
      join(resolvedDir, 'authoring', 'state.yaml'),
      join(resolvedDir, 'state.yaml'),
    ]
    for (const candidate of stateCandidates) {
      try {
        const info = await lstat(candidate)
        if (info.isFile()) {
          const packageId = compiledCard.id?.trim() || binding.devCardId
          compiledState = await checkSimpleStateFile(candidate, {
            templateIdPrefix: `card-var.${packageId}`,
          })
          break
        }
      } catch {
        // Ignore missing candidate
      }
    }

    const committed = await backend.updateCard({
      cardId: binding.devCardId,
      name: compiledCard.name,
      ...(compiledCard.userName !== undefined ? { userName: compiledCard.userName } : {}),
      ...(compiledCard.description !== undefined ? { description: compiledCard.description } : {}),
      opening: compiledCard.opening,
      ...(compiledCard.macros ? { macros: compiledCard.macros } : {}),
      ...(nextMedia ? { media: nextMedia } : {}),
      ...(compiledState ? {
        stateTemplates: compiledState.stateTemplates,
        stateDefinitionIds: compiledState.stateTemplates.map(item => item.id),
        timelineStateBindings: compiledState.timelineStateBindings,
        ...(compiledState.entityTypes ? { stateEntityTypes: compiledState.entityTypes } : {}),
        ...(compiledState.entities ? { timelineStateEntities: compiledState.entities } : {}),
      } : {}),
    })
    updatedCard = {
      cardId: binding.devCardId,
      ...(typeof committed.card.version === 'number' ? { version: committed.card.version } : {}),
      updatedMedia,
    }
  }

  // 1. Non-destructive resource definition push (never clears live dev session state)
  if (binding.resources && binding.resources.length > 0) {
    const inputs = await Promise.all(binding.resources.map(async entry => {
      const dir = resolve(resolvedDir, entry.directory)
      const resource = await loadResourceAuthoring(dir)
      if (resource.id !== entry.resourceId) {
        throw new ValidationCliError(
          `Resource ID mismatch in ${entry.directory}: expected ${entry.resourceId}, got ${resource.id}`,
          'dev.resource_id_mismatch',
        )
      }
      return {
        resource,
        expectedVersion: entry.version,
        expectedDigest: entry.digest,
      }
    }))
    const response = await backend.applyResourceAuthoring({ resources: inputs })
    const updatedBindings: DevResourceBinding[] = []
    for (const entry of binding.resources) {
      const committed = response.resources.find(item => item.resource.id === entry.resourceId)
      if (!committed) {
        throw new AuthoringCliError(
          `Studio did not return committed snapshot for resource ${entry.resourceId}`,
          EXIT_CODE.RUNTIME_ERROR,
          'dev.missing_committed_resource',
        )
      }
      appliedResources.push({
        resourceId: committed.resource.id,
        version: committed.version,
        digest: committed.digest,
      })
      updatedBindings.push({
        directory: entry.directory,
        resourceId: committed.resource.id,
        version: committed.version,
        digest: committed.digest,
      })
    }
    binding = { ...binding, resources: updatedBindings }
  }

  // 2. Refresh script mounts ONLY on the explicitly bound dev card (formal cards keep adoptedSourceDigest gate)
  if (binding.devCardId) {
    const rawMounts = await backend.listLoomScriptMounts({ target: { kind: 'card', cardId: binding.devCardId } })
    const mountIds = extractScriptMountIds(rawMounts, binding.devCardId)
    for (const mountId of mountIds) {
      await backend.refreshLoomScriptMount({ mountId })
      refreshedScriptMounts.push(mountId)
    }
  }

  // 3. Classify extension dist/ vs manifest.json changes (DA-02)
  if (binding.extension) {
    const ext = binding.extension
    extensionChange = await classifyExtensionChanges(resolvedDir, ext)
    if (extensionChange.requiresRestartOrRediscover) {
      requiresRestartOrRediscover = true
      if (extensionChange.message) warnings.push(extensionChange.message)
      if (options.acknowledgeManifestChange && extensionChange.manifestSha256) {
        binding = {
          ...binding,
          extension: { ...ext, manifestSha256: extensionChange.manifestSha256 },
        }
      }
    } else {
      // JS-only change: safe to hot-reload individual extension modules
      if (!ext.manifestSha256 && extensionChange.manifestSha256) {
        binding = {
          ...binding,
          extension: { ...ext, manifestSha256: extensionChange.manifestSha256 },
        }
      }
      for (const moduleId of ext.moduleIds) {
        await backend.reloadExtensionModule({
          packageId: ext.packageId,
          moduleId,
          target: ext.target,
        })
        reloadedModules.push({ packageId: ext.packageId, moduleId })
      }
    }
  }

  await writeDevTarget(resolvedDir, binding)

  return {
    ok: !requiresRestartOrRediscover,
    projectDir: resolvedDir,
    targetKind: binding.targetKind,
    endpoint: binding.endpoint,
    devCardId: binding.devCardId,
    preservedSessionState: true,
    ...(updatedCard ? { updatedCard } : {}),
    appliedResources,
    refreshedScriptMounts,
    reloadedModules,
    ...(extensionChange ? { extensionChange } : {}),
    requiresRestartOrRediscover,
    warnings,
  }
}

export type WatchDevOptions = PushDevOptions & {
  debounceMs?: number
  onPush?: (result: DevPushResult) => void
  onError?: (error: unknown) => void
}

export async function watchDevLoop(
  backend: DevLoopBackend,
  projectDir: string,
  options: WatchDevOptions = {},
): Promise<{ close: () => void }> {
  const resolvedDir = resolve(projectDir)
  const debounceMs = options.debounceMs ?? 250
  let stopped = false
  let pending = false
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const drain = async () => {
    if (running || stopped) return
    running = true
    try {
      while (pending && !stopped) {
        pending = false
        try {
          const result = await pushDevTarget(backend, resolvedDir, options)
          options.onPush?.(result)
        } catch (error) {
          options.onError?.(error)
        }
      }
    } finally {
      running = false
    }
  }

  const watcher = watch(resolvedDir, { recursive: true }, (_event, filename) => {
    const parts = filename?.toString().split(/[\\/]/) ?? []
    if (parts.includes('.loom') || parts.includes('node_modules') || parts.includes('.git')) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      pending = true
      void drain()
    }, debounceMs)
  })

  const close = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    watcher.close()
  }

  watcher.on('error', error => {
    options.onError?.(error)
    close()
  })

  // Initial push on startup
  pending = true
  await drain()

  return { close }
}
