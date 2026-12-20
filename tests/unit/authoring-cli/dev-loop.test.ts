import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  loadResourceAuthoring,
  pushDevTarget,
  readDevTarget,
  writeCardAuthoringDirectory,
  writeDevTarget,
  writeResourceAuthoring,
  type DevLoopBackend,
} from '../../../packages/authoring-cli/src/index.js'

const DEV_ENDPOINT = ['http:', '', '127.0.0.1:4321'].join('/')
const OFFICIAL_LORE_DIR = resolve('official/extensions/loom-assistant/authoring/knowledge')

describe('WP-08: dev-loop push --dev & extension change classification', () => {
  it('refuses to push without an explicit .loom/dev-target.json binding (protects formal player cards)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-dev-unbound-'))
    try {
      const backend: DevLoopBackend = {
        endpoint: DEV_ENDPOINT,
        applyResourceAuthoring: vi.fn(),
        listLoomScriptMounts: vi.fn(),
        refreshLoomScriptMount: vi.fn(),
        reloadExtensionModule: vi.fn(),
      }

      await expect(pushDevTarget(backend, dir)).rejects.toThrow(/explicit dev target binding/i)
      expect(backend.applyResourceAuthoring).not.toHaveBeenCalled()
      expect(backend.refreshLoomScriptMount).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('pushes resource definitions non-destructively and refreshes script mounts ONLY on the bound devCardId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-dev-push-'))
    try {
      const resource = await loadResourceAuthoring(OFFICIAL_LORE_DIR)
      await writeResourceAuthoring(join(dir, 'lore'), resource)
      await writeDevTarget(dir, {
        schemaVersion: 1,
        endpoint: DEV_ENDPOINT,
        targetKind: 'card',
        devCardId: 'card-dev-01',
        resources: [
          { directory: 'lore', resourceId: resource.id, version: 1, digest: 'sha256:v1' },
        ],
        updatedAt: new Date().toISOString(),
      })

      const applyMock = vi.fn().mockResolvedValue({
        resources: [{ resource, version: 2, digest: 'sha256:v2' }],
      })
      const listMountsMock = vi.fn().mockResolvedValue({
        mounts: [
          { mountId: 'mount-dev-a', cardId: 'card-dev-01' },
          { mountId: 'mount-player-formal', cardId: 'card-formal-99' },
        ],
      })
      const refreshMountMock = vi.fn().mockResolvedValue({ ok: true })
      const backend: DevLoopBackend = {
        endpoint: DEV_ENDPOINT,
        applyResourceAuthoring: applyMock,
        listLoomScriptMounts: listMountsMock,
        refreshLoomScriptMount: refreshMountMock,
        reloadExtensionModule: vi.fn(),
      }

      const result = await pushDevTarget(backend, dir)
      expect(result.ok).toBe(true)
      expect(result.preservedSessionState).toBe(true)
      expect(result.appliedResources).toEqual([
        { resourceId: resource.id, version: 2, digest: 'sha256:v2' },
      ])
      // Only mount belonging to card-dev-01 is refreshed; formal player card mount is untouched
      expect(listMountsMock).toHaveBeenCalledWith({ target: { kind: 'card', cardId: 'card-dev-01' } })
      expect(result.refreshedScriptMounts).toEqual(['mount-dev-a'])
      expect(refreshMountMock).toHaveBeenCalledTimes(1)
      expect(refreshMountMock).toHaveBeenCalledWith({ mountId: 'mount-dev-a' })

      const saved = await readDevTarget(dir)
      expect(saved?.resources?.[0]?.version).toBe(2)
      expect(saved?.resources?.[0]?.digest).toBe('sha256:v2')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reloads JS modules on JS-only extension changes and flags requiresRestartOrRediscover when manifest.json hash changes (DA-02)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-dev-ext-'))
    try {
      const manifestFile = join(dir, 'manifest.json')
      await writeFile(manifestFile, JSON.stringify({ id: 'ext.hud', version: '1.0.0' }, null, 2))

      const reloadMock = vi.fn().mockResolvedValue({ ok: true })
      const backend: DevLoopBackend = {
        endpoint: DEV_ENDPOINT,
        applyResourceAuthoring: vi.fn(),
        listLoomScriptMounts: vi.fn().mockResolvedValue([]),
        refreshLoomScriptMount: vi.fn(),
        reloadExtensionModule: reloadMock,
      }

      // First push binds extension and runs reloadModule (JS-only)
      const first = await pushDevTarget(backend, dir, {
        bindExtension: 'ext.hud',
        moduleIds: ['hud-renderer'],
      })
      expect(first.ok).toBe(true)
      expect(first.requiresRestartOrRediscover).toBe(false)
      expect(first.extensionChange?.kind).toBe('js-only')
      expect(first.reloadedModules).toEqual([{ packageId: 'ext.hud', moduleId: 'hud-renderer' }])
      expect(reloadMock).toHaveBeenCalledTimes(1)

      // Mutate manifest.json -> hash changes -> must NOT call reloadModule, must flag requiresRestartOrRediscover
      await writeFile(manifestFile, JSON.stringify({ id: 'ext.hud', version: '1.1.0', permissions: ['state'] }, null, 2))
      const second = await pushDevTarget(backend, dir)
      expect(second.ok).toBe(false)
      expect(second.requiresRestartOrRediscover).toBe(true)
      expect(second.extensionChange?.kind).toBe('manifest-changed')
      expect(second.reloadedModules).toEqual([])
      expect(second.warnings[0]).toMatch(/manifest\.json hash changed/i)
      expect(reloadMock).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('updates card profile, openings, and local avatar/background media on the bound devCardId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-dev-card-media-'))
    try {
      await writeCardAuthoringDirectory(dir, {
        id: 'card.media-sync',
        name: '雾港茶馆（更新版）',
        description: '更新后的角色简介',
        opening: { id: 'default', content: '欢迎回到雾港茶馆。' },
        rules: [],
      })
      await mkdir(join(dir, 'assets'), { recursive: true })
      await writeFile(join(dir, 'assets', 'avatar.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
      await writeFile(join(dir, 'assets', 'background.webp'), new Uint8Array([0x52, 0x49, 0x46, 0x46]))
      await writeDevTarget(dir, {
        schemaVersion: 1,
        endpoint: DEV_ENDPOINT,
        targetKind: 'card',
        devCardId: 'card-dev-media',
        updatedAt: new Date().toISOString(),
      })

      const uploadMock = vi.fn()
        .mockResolvedValueOnce({ asset: { id: 'asset-avatar-new' } })
        .mockResolvedValueOnce({ asset: { id: 'asset-bg-new' } })
      const updateCardMock = vi.fn().mockResolvedValue({
        card: { id: 'card-dev-media', version: 3, media: { avatarAssetId: 'asset-avatar-new', coverAssetId: 'asset-bg-new' } },
      })
      const backend: DevLoopBackend = {
        endpoint: DEV_ENDPOINT,
        getCard: vi.fn().mockResolvedValue({ card: { id: 'card-dev-media', version: 2, media: { avatarAssetId: 'asset-old-green' } } }),
        updateCard: updateCardMock,
        uploadImageAsset: uploadMock,
        applyResourceAuthoring: vi.fn(),
        listLoomScriptMounts: vi.fn().mockResolvedValue([]),
        refreshLoomScriptMount: vi.fn(),
        reloadExtensionModule: vi.fn(),
      }

      const result = await pushDevTarget(backend, dir)
      expect(result.ok).toBe(true)
      expect(result.updatedCard).toEqual({
        cardId: 'card-dev-media',
        version: 3,
        updatedMedia: ['avatar', 'background'],
      })
      expect(uploadMock).toHaveBeenCalledTimes(2)
      expect(uploadMock).toHaveBeenNthCalledWith(1, expect.any(Uint8Array), 'image/png', 'avatar.png')
      expect(uploadMock).toHaveBeenNthCalledWith(2, expect.any(Uint8Array), 'image/webp', 'background.webp')
      expect(updateCardMock).toHaveBeenCalledWith(expect.objectContaining({
        cardId: 'card-dev-media',
        name: '雾港茶馆（更新版）',
        media: { avatarAssetId: 'asset-avatar-new', coverAssetId: 'asset-bg-new' },
      }))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
