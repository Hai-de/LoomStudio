import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  decodeUnifiedCardPackageBytes,
} from '../../../apps/studio-server/src/codecs/unified-package-v3.js'
import {
  importCardTarget,
  initAuthoringProject,
  packCardPackageV3,
  readDevTarget,
  type CardImportBackend,
} from '../../../packages/authoring-cli/src/index.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const TEST_ENDPOINT = ['http:', '', '127.0.0.1:18010'].join('/')

describe('loom-author import command', () => {
  it('auto-packs a card project directory, uploads a host-decodable v3 bundle, and binds .loom/dev-target.json with --bind-dev', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-import-dir-'))
    try {
      const projectDir = join(dir, 'my-rpg')
      await initAuthoringProject(projectDir, {
        template: 'card-rpg',
        id: 'author.import-rpg',
        displayName: 'Import RPG',
      })

      let uploadedBytes: Uint8Array | undefined
      const backend: CardImportBackend = {
        endpoint: TEST_ENDPOINT,
        importBundle: async bytes => {
          uploadedBytes = bytes
          const decoded = await decodeUnifiedCardPackageBytes(bytes)
          return { card: { id: 'card-dev-001', name: decoded.artifact.card.name } }
        },
        importPng: async () => {
          throw new Error('Expected bundle route, not PNG route')
        },
      }

      const result = await importCardTarget(backend, projectDir, { bindDev: true })
      expect(result.ok).toBe(true)
      expect(result.sourceKind).toBe('directory')
      expect(result.cardId).toBe('card-dev-001')
      expect(result.cardName).toBe('Import RPG')
      expect(result.boundDevTarget).toContain('.loom/dev-target.json')
      expect(uploadedBytes?.byteLength).toBeGreaterThan(100)

      const devBinding = await readDevTarget(projectDir)
      expect(devBinding?.endpoint).toBe(TEST_ENDPOINT)
      expect(devBinding?.targetKind).toBe('card')
      expect(devBinding?.devCardId).toBe('card-dev-001')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('imports a pre-packed .zip file via importBundle and a .png file via importPng', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-import-files-'))
    try {
      const projectDir = join(dir, 'my-minimal')
      await initAuthoringProject(projectDir, {
        template: 'card-minimal',
        id: 'author.import-min',
        displayName: 'Minimal Import',
      })

      const zipPath = join(dir, 'minimal.zip')
      const pngPath = join(dir, 'minimal.png')
      await packCardPackageV3(projectDir, zipPath)
      await packCardPackageV3(projectDir, pngPath, { coverPng: TINY_PNG })

      const calls: string[] = []
      const backend: CardImportBackend = {
        endpoint: TEST_ENDPOINT,
        importBundle: async bytes => {
          calls.push('bundle')
          const decoded = await decodeUnifiedCardPackageBytes(bytes)
          return { card: { id: 'card-zip-1', name: decoded.artifact.card.name } }
        },
        importPng: async bytes => {
          calls.push('png')
          const decoded = await decodeUnifiedCardPackageBytes(bytes)
          return { card: { id: 'card-png-1', name: decoded.artifact.card.name } }
        },
      }

      const zipRes = await importCardTarget(backend, zipPath)
      expect(zipRes.sourceKind).toBe('zip')
      expect(zipRes.cardId).toBe('card-zip-1')

      const pngRes = await importCardTarget(backend, pngPath)
      expect(pngRes.sourceKind).toBe('png')
      expect(pngRes.cardId).toBe('card-png-1')

      expect(calls).toEqual(['bundle', 'png'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a non-card directory cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-import-bad-'))
    try {
      await writeFile(join(dir, 'README.md'), '# not a card\n', 'utf8')
      const backend: CardImportBackend = {
        endpoint: TEST_ENDPOINT,
        importBundle: async () => ({}),
        importPng: async () => ({}),
      }
      await expect(importCardTarget(backend, dir)).rejects.toThrow(/not a card project/i)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('defaults to artifactId deduplication and honors replaceCardId and --as-copy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-import-dedupe-'))
    try {
      const projectDir = join(dir, 'my-dedupe')
      await initAuthoringProject(projectDir, {
        template: 'card-minimal',
        id: 'author.import-dedupe',
        displayName: 'Dedupe Card',
      })
      const zipPath = join(dir, 'dedupe.zip')
      await packCardPackageV3(projectDir, zipPath)

      const seenOptions: Array<{ replaceCardId?: string; replaceByArtifactId?: boolean } | undefined> = []
      const backend: CardImportBackend = {
        endpoint: TEST_ENDPOINT,
        importBundle: async (_bytes, opts) => {
          seenOptions.push(opts)
          return { card: { id: 'card-dedupe-1', name: 'Dedupe Card' }, replaced: Boolean(opts?.replaceByArtifactId) }
        },
        importPng: async () => {
          throw new Error('Unexpected PNG route')
        },
      }

      const updated = await importCardTarget(backend, zipPath, { replaceCardId: 'card-dedupe-1' })
      expect(updated.replaced).toBe(true)

      const copied = await importCardTarget(backend, zipPath, { asCopy: true })
      expect(copied.replaced).toBeUndefined()

      expect(seenOptions).toEqual([
        { replaceCardId: 'card-dedupe-1', replaceByArtifactId: true },
        undefined,
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
