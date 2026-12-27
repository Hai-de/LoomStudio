import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseExtensionManifest } from '../../../packages/kernel/src/extension-host/manifest.js'
import {
  exportExtensionPackageZip,
  installExtensionPackageFromDirectory,
} from '../../../packages/kernel/src/extension-manager/extension-package-installer.js'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function baseManifest(overrides: Record<string, unknown> = {}) {
  return {
    manifestVersion: 3,
    kind: 'extension',
    id: 'test.icon-pack',
    version: '1.0.0',
    displayName: 'Test Icons',
    engines: { studio: '^0.1.0' },
    modules: [],
    ...overrides,
  }
}

describe('contributes.iconPacks manifest and package validation', () => {
  it('accepts a valid declarative icon pack contribution', () => {
    const manifest = parseExtensionManifest(baseManifest({
      contributes: {
        iconPacks: [{
          id: 'mocha',
          label: 'Mocha',
          description: 'Mocha icons',
          source: './mocha.icons.json',
          previewIcons: ['./svg/folder.svg', './svg/rules.svg'],
        }],
      },
    }))
    expect(manifest.contributes?.iconPacks).toHaveLength(1)
  })

  it('rejects icon packs on timeline packages, duplicate ids, traversal paths, and >4 previewIcons', () => {
    expect(() => parseExtensionManifest(baseManifest({
      participation: 'timeline',
      contributes: {
        iconPacks: [{ id: 'mocha', label: 'Mocha', source: './mocha.icons.json' }],
      },
    }))).toThrow(/Timeline packages cannot contribute file tree icon packs/)

    expect(() => parseExtensionManifest(baseManifest({
      contributes: {
        iconPacks: [
          { id: 'dup', label: 'A', source: './a.json' },
          { id: 'dup', label: 'B', source: './b.json' },
        ],
      },
    }))).toThrow(/invalid or duplicated/)

    expect(() => parseExtensionManifest(baseManifest({
      contributes: {
        iconPacks: [{ id: 'bad', label: 'Bad', source: '../escape.json' }],
      },
    }))).toThrow(/package-relative JSON file/)

    expect(() => parseExtensionManifest(baseManifest({
      contributes: {
        iconPacks: [{
          id: 'too-many',
          label: 'Too Many',
          source: './pack.json',
          previewIcons: ['./a.svg', './b.svg', './c.svg', './d.svg', './e.svg'],
        }],
      },
    }))).toThrow(/at most 4/)
  })

  it('rejects exporting an icon pack when a referenced SVG asset is missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-icon-pack-missing-'))
    tempDirs.push(dir)
    const manifest = baseManifest({
      contributes: {
        iconPacks: [{ id: 'broken', label: 'Broken', source: './pack.json' }],
      },
    })
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
    await writeFile(join(dir, 'pack.json'), JSON.stringify({
      schemaVersion: 1,
      defaults: { folder: { closed: 'svg/missing.svg' } },
    }))
    const parsed = parseExtensionManifest(manifest)
    await expect(exportExtensionPackageZip(dir, parsed)).rejects.toThrow(/iconPack asset is missing: svg\/missing\.svg/)
  })

  it('validates, exports, and installs the official Catppuccin icon pack extension end-to-end', async () => {
    const officialDir = resolve(process.cwd(), 'official/extensions/catppuccin-icons')
    const manifest = parseExtensionManifest(JSON.parse(await readFile(join(officialDir, 'manifest.json'), 'utf8')))
    expect(manifest.id).toBe('official.catppuccin-icons')
    expect(manifest.contributes?.iconPacks).toHaveLength(1)

    const zip = await exportExtensionPackageZip(officialDir, manifest)
    expect(zip.byteLength).toBeGreaterThan(1024)

    const installRoot = await mkdtemp(join(tmpdir(), 'loom-icon-pack-install-'))
    tempDirs.push(installRoot)
    const installed = await installExtensionPackageFromDirectory({
      sourceDirectory: officialDir,
      installedDirectory: installRoot,
      flat: true,
    })
    expect(installed.manifest.id).toBe('official.catppuccin-icons')
  })
})
