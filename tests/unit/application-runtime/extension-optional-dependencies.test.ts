import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import {
  createApplicationRuntime,
  type ImportExtensionPackageResourcesInput,
} from '@loom-studio/application-runtime'
import { createAgentStore, createNarrativeStore, createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createId, nowIso } from '@loom-studio/shared'
import { parseExtensionManifest } from '../../../packages/kernel/src/extension-host/manifest.js'

function fixture() {
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: nowIso })
  const documents = createSqliteDocumentStore({ engine })
  const promptResources = createPromptResourceStore({ engine })
  const agents = createAgentStore({ engine })
  const narratives = createNarrativeStore({ engine })
  const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-optional-deps-'))
  const blobs = createBlobStore({ engine, rootDirectory, createId, now: nowIso })
  onTestFinished(() => rmSync(rootDirectory, { recursive: true, force: true }))
  const runtime = createApplicationRuntime({
    dataEngine: engine,
    documents,
    promptResources,
    blobs,
    agents,
    narratives,
    validatePackageAsset: async () => undefined,
  })
  return { engine, documents, promptResources, runtime }
}

function basePresetInput(packageId: string, overrides?: Partial<ImportExtensionPackageResourcesInput>): ImportExtensionPackageResourcesInput {
  return {
    packageId,
    packageVersion: '1.0.0',
    promptResources: [{
      contribution: { id: `${packageId}.preset`, resourceKind: 'preset', source: 'preset.json' },
      artifact: {
        format: 'loom.promptResource',
        schemaVersion: 2,
        resourceKind: 'preset',
        rootNode: { id: `${packageId}.root`, kind: 'module', label: 'Preset' },
      },
    }],
    agentTools: [],
    transformRules: [],
    textExtractors: [],
    ...overrides,
  }
}

describe('Explicit optional extension dependencies', () => {
  it('validates manifest optional flag and keeps external Agent Tool mounts strictly required', () => {
    const valid = parseExtensionManifest({
      manifestVersion: 3,
      id: 'example.consumer',
      version: '1.0.0',
      displayName: 'Consumer',
      engines: { studio: '^1.0.0' },
      dependencies: [
        { id: 'official.catppuccin-icons', version: '^1.0.0', target: 'global', optional: true },
      ],
    })
    expect(valid.dependencies?.[0]?.optional).toBe(true)

    expect(() => parseExtensionManifest({
      manifestVersion: 3,
      id: 'example.consumer',
      version: '1.0.0',
      displayName: 'Consumer',
      engines: { studio: '^1.0.0' },
      dependencies: [
        { id: 'official.catppuccin-icons', version: '^1.0.0', optional: 'yes' },
      ],
    })).toThrow('Manifest dependency optional flag must be a boolean')

    expect(() => parseExtensionManifest({
      manifestVersion: 3,
      id: 'example.consumer',
      version: '1.0.0',
      displayName: 'Consumer',
      engines: { studio: '^1.0.0' },
      dependencies: [
        { id: 'example.tools', version: '^1.0.0', target: 'global', optional: true },
      ],
      contributes: {
        promptResources: [{
          id: 'preset',
          resourceKind: 'preset',
          source: 'preset.json',
          toolMounts: [{
            reference: { kind: 'external', packageId: 'example.tools', contributionId: 'example.tools/run', target: 'global' },
          }],
        }],
      },
    })).toThrow('External Agent Tool requires a declared dependency: example.tools')
  })

  it('imports resources and cross-package icons when an optional dependency is missing, and allows uninstalling it when present', async () => {
    const { engine, runtime } = fixture()
    try {
      const icon = { kind: 'package' as const, packageId: 'official.catppuccin-icons', path: 'svg/folder.svg', scope: 'global' as const }
      const consumerInput = basePresetInput('example.consumer', {
        dependencies: [
          { id: 'official.catppuccin-icons', version: '^1.0.0', target: 'global', optional: true },
        ],
        promptResources: [{
          contribution: { id: 'example.consumer.preset', resourceKind: 'preset', source: 'preset.json' },
          artifact: {
            format: 'loom.promptResource',
            schemaVersion: 2,
            resourceKind: 'preset',
            metadata: { icon },
            rootNode: { id: 'example.consumer.root', kind: 'module', label: 'Consumer Preset' },
          },
        }],
      })

      // Succeeds even though official.catppuccin-icons is not installed.
      const imported = await runtime.importExtensionPackageResources(consumerInput)
      const resource = (await runtime.getPromptResource({ resourceId: imported.promptResources[0]!.resourceId })).resource
      expect(resource.metadata).toEqual({ icon: { ...icon, target: { kind: 'global' } } })

      // Install the optional provider, then uninstall it: optional consumer must NOT block uninstall.
      await runtime.importExtensionPackageResources(basePresetInput('official.catppuccin-icons', { promptResources: [] }))
      const providerInstall = (await runtime.listExtensionInstallations()).installations.find(item => item.packageId === 'official.catppuccin-icons')!
      await expect(runtime.uninstallExtensionInstallation({
        packageId: 'official.catppuccin-icons',
        expectedInstallationVersion: providerInstall.version,
      })).resolves.toMatchObject({ packageId: 'official.catppuccin-icons', uninstalled: true })
    } finally {
      await engine.close()
    }
  })

  it('keeps required dependencies blocking uninstall and rejects optional external tool references at runtime', async () => {
    const { engine, runtime } = fixture()
    try {
      await runtime.importExtensionPackageResources(basePresetInput('example.provider', {
        promptResources: [],
        agentTools: [{
          contribution: { id: 'example.provider/ping', source: 'ping.json' },
          definition: { name: 'Ping', description: 'Ping tool', input: { kind: 'structured', schema: { type: 'object' } } },
        }],
      }))

      // Optional dependency cannot satisfy an external Agent Tool mount.
      await expect(runtime.importExtensionPackageResources(basePresetInput('example.bad-tool-consumer', {
        dependencies: [{ id: 'example.provider', version: '^1.0.0', target: 'global', optional: true }],
        promptResources: [{
          contribution: {
            id: 'example.bad-tool-consumer.preset',
            resourceKind: 'preset',
            source: 'preset.json',
            toolMounts: [{
              reference: { kind: 'external', packageId: 'example.provider', contributionId: 'example.provider/ping', target: 'global' },
            }],
          },
          artifact: {
            format: 'loom.promptResource',
            schemaVersion: 2,
            resourceKind: 'preset',
            rootNode: { id: 'example.bad-tool-consumer.root', kind: 'module', label: 'Bad Consumer' },
          },
        }],
      }))).rejects.toThrow('External Agent Tool requires a non-optional dependency: example.provider')

      // Required dependency still blocks uninstalling the provider.
      await runtime.importExtensionPackageResources(basePresetInput('example.required-consumer', {
        dependencies: [{ id: 'example.provider', version: '^1.0.0', target: 'global' }],
      }))
      const providerInstall = (await runtime.listExtensionInstallations()).installations.find(item => item.packageId === 'example.provider')!
      await expect(runtime.uninstallExtensionInstallation({
        packageId: 'example.provider',
        expectedInstallationVersion: providerInstall.version,
      })).rejects.toThrow('cannot be uninstalled')
    } finally {
      await engine.close()
    }
  })

  it('supports optional Card framework extensionDependencies while keeping defaultPreset strictly required', async () => {
    const { engine, runtime } = fixture()
    try {
      await expect(runtime.validateCardFramework({
        card: {
          extensionDependencies: [
            { id: 'official.catppuccin-icons', version: '^1.0.0', target: 'global', optional: true },
          ],
        },
      })).resolves.toEqual({})

      await expect(runtime.validateCardFramework({
        card: {
          extensionDependencies: [
            { id: 'official.loom-assistant', version: '^1.0.0', target: 'global', optional: true },
          ],
          defaultPreset: { packageId: 'official.loom-assistant', contributionId: 'default', target: 'global' },
        },
      })).rejects.toThrow('Card default Preset requires a declared global extension dependency')
    } finally {
      await engine.close()
    }
  })
})
