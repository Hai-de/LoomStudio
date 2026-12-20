import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isPng } from '@loom-studio/kernel/platform'
import { ValidationCliError } from './errors.js'
import { writeDevTarget } from './dev-loop.js'
import {
  isCardProjectDirectory,
  packCardPackageV3,
  type PackCardPackageV3Options,
} from './package-v3.js'
import type { StudioRpcClient } from './studio-client.js'

export type CardImportOptions = {
  replaceCardId?: string
  replaceByArtifactId?: boolean
}

export type CardImportBackend = {
  readonly endpoint: string
  importBundle(bytes: Uint8Array, options?: CardImportOptions): Promise<unknown>
  importPng(bytes: Uint8Array, options?: CardImportOptions): Promise<unknown>
}

export type ImportCardTargetOptions = PackCardPackageV3Options & {
  bindDev?: boolean
  token?: string
  replaceCardId?: string
  asCopy?: boolean
}

export type ImportCardTargetResult = {
  ok: true
  endpoint: string
  source: string
  sourceKind: 'directory' | 'zip' | 'png'
  cardId: string
  cardName?: string
  replaced?: boolean
  boundDevTarget?: string
}

export function createStudioCardImportBackend(client: StudioRpcClient): CardImportBackend {
  return {
    endpoint: client.endpoint,
    importBundle: (bytes, options) => client.cards.importBundle(bytes, options),
    importPng: (bytes, options) => client.cards.importPng(bytes, options),
  }
}

function extractImportedCard(raw: unknown): { cardId: string; cardName?: string; replaced?: boolean } {
  if (!raw || typeof raw !== 'object') {
    throw new ValidationCliError('Studio import response did not include a card object', 'import.invalid_response')
  }
  const obj = raw as Record<string, unknown>
  const card = (obj.card && typeof obj.card === 'object' ? obj.card : obj) as Record<string, unknown>
  const cardId = typeof card.id === 'string' && card.id.trim() ? card.id.trim() : undefined
  if (!cardId) {
    throw new ValidationCliError('Studio import response is missing card.id', 'import.missing_card_id')
  }
  const cardName = typeof card.name === 'string' && card.name.trim() ? card.name.trim() : undefined
  const replaced = obj.replaced === true
  return { cardId, ...(cardName ? { cardName } : {}), ...(replaced ? { replaced: true } : {}) }
}

/**
 * Automatically pack (if given a card project directory) and import a character card
 * (`.zip`, `.png`, or card authoring directory) into a running LoomStudio instance.
 * Defaults to updating an existing card with matching `devCardId` / `artifactId` in place
 * unless `asCopy` is true. Optionally binds `.loom/dev-target.json` when `bindDev` is true.
 */
export async function importCardTarget(
  backend: CardImportBackend,
  targetPath: string,
  options: ImportCardTargetOptions = {},
): Promise<ImportCardTargetResult> {
  const resolved = resolve(targetPath)
  const info = await lstat(resolved)

  if (info.isSymbolicLink()) {
    throw new ValidationCliError(`Import target must not be a symbolic link: ${resolved}`, 'import.invalid_target')
  }

  let bytes: Uint8Array
  let sourceKind: 'directory' | 'zip' | 'png'
  let usePngRoute = false

  if (info.isDirectory()) {
    if (!(await isCardProjectDirectory(resolved))) {
      throw new ValidationCliError(
        `Directory is not a card project (expected authoring/card/card.yaml or manifest.json with kind: "card"): ${resolved}`,
        'import.not_a_card_project',
      )
    }
    const scratchDir = await mkdtemp(join(tmpdir(), 'loom-import-'))
    try {
      const ext = options.coverPng ? 'png' : 'zip'
      const tempOut = join(scratchDir, `card.${ext}`)
      await packCardPackageV3(resolved, tempOut, {
        id: options.id,
        version: options.version,
        displayName: options.displayName,
        coverPng: options.coverPng,
        runBuildCommands: options.runBuildCommands,
      })
      bytes = await readFile(tempOut)
      sourceKind = 'directory'
      usePngRoute = Boolean(options.coverPng)
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  } else if (info.isFile()) {
    bytes = await readFile(resolved)
    usePngRoute = isPng(bytes)
    sourceKind = usePngRoute ? 'png' : 'zip'
  } else {
    throw new ValidationCliError(`Import target must be a card directory or .zip/.png file: ${resolved}`, 'import.invalid_target')
  }

  const importOptions: CardImportOptions | undefined = options.asCopy
    ? undefined
    : {
        ...(options.replaceCardId ? { replaceCardId: options.replaceCardId } : {}),
        replaceByArtifactId: true,
      }

  const rawResponse = usePngRoute
    ? await backend.importPng(bytes, importOptions)
    : await backend.importBundle(bytes, importOptions)
  const { cardId, cardName, replaced } = extractImportedCard(rawResponse)

  let boundDevTarget: string | undefined
  if (options.bindDev) {
    if (!info.isDirectory()) {
      throw new ValidationCliError('--bind-dev can only be used when importing from a card project directory', 'import.bind_dev_requires_dir')
    }
    boundDevTarget = await writeDevTarget(resolved, {
      schemaVersion: 1,
      endpoint: backend.endpoint,
      ...(options.token ? { token: options.token } : {}),
      targetKind: 'card',
      devCardId: cardId,
      updatedAt: new Date().toISOString(),
    })
  }

  return {
    ok: true,
    endpoint: backend.endpoint,
    source: resolved,
    sourceKind,
    cardId,
    ...(cardName ? { cardName } : {}),
    ...(replaced ? { replaced: true } : {}),
    ...(boundDevTarget ? { boundDevTarget } : {}),
  }
}
