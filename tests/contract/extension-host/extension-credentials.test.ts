import { createInMemoryDiagnosticsRegistry } from '@loom-studio/kernel/diagnostics'
import { createInMemoryDocumentStore } from '@loom-studio/kernel/document-store'
import { createExtensionHost } from '@loom-studio/kernel/extension-host'
import type { ExtensionManifest } from '@loom-studio/extension-sdk'
import { afterEach, describe, expect, it } from 'vitest'

const activeHosts: Array<{ host: ReturnType<typeof createExtensionHost>; documents: ReturnType<typeof createInMemoryDocumentStore> }> = []

afterEach(async () => {
  for (const active of activeHosts.splice(0).reverse()) {
    await active.host.disposeAll()
    await active.documents.close()
  }
})

describe('Extension credential host API', () => {
  it('exposes write-only credential management and callback-scoped use', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const values = new Map<string, string>()
    const operations: string[] = []
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name, ownerPackageId, ownerModuleId, handler, ownerInstanceId, dispose: () => undefined,
      }),
      extensionCredentialStatus: async input => {
        operations.push(`status:${input.key}`)
        const value = values.get(input.key)
        return value ? { configured: true, updatedAt: '2026-12-04T00:00:00.000Z' } : { configured: false }
      },
      setExtensionCredential: async (input, value) => {
        operations.push(`set:${input.key}`)
        values.set(input.key, value)
        return { configured: true, updatedAt: '2026-12-04T00:00:00.000Z' }
      },
      removeExtensionCredential: async input => {
        operations.push(`remove:${input.key}`)
        values.delete(input.key)
        return { configured: false }
      },
      useExtensionCredential: async (input, _signal, operation) => {
        operations.push(`use:${input.key}`)
        return await operation(values.get(input.key) ?? '')
      },
    })
    activeHosts.push({ host, documents })
    const observed: unknown[] = []
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.credentials',
      version: '1.0.0',
      displayName: 'Credentials',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'credentials.use': true, 'credentials.manage': true },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      load: async () => ({
        async activate(context) {
          observed.push(await context.credentials.status({ key: 'apiKey' }))
          observed.push(await context.credentials.set({ key: 'apiKey' }, 'sk-test'))
          observed.push(await context.credentials.use({ key: 'apiKey' }, async value => value))
          observed.push(await context.credentials.status({ key: 'apiKey' }))
          observed.push(await context.credentials.remove({ key: 'apiKey' }))
        },
      }),
    })

    expect((await host.activate('example.credentials', 'server')).state).toBe('active')
    expect(observed).toEqual([
      { configured: false },
      { configured: true, updatedAt: '2026-12-04T00:00:00.000Z' },
      'sk-test',
      { configured: true, updatedAt: '2026-12-04T00:00:00.000Z' },
      { configured: false },
    ])
    expect(operations).toEqual(['status:apiKey', 'set:apiKey', 'use:apiKey', 'status:apiKey', 'remove:apiKey'])
  })
})
