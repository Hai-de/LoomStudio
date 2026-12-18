import { createInMemoryDiagnosticsRegistry } from '@loom-studio/kernel/diagnostics'
import { createInMemoryDocumentStore } from '@loom-studio/kernel/document-store'
import { createExtensionHost } from '@loom-studio/kernel/extension-host'
import type { ExtensionManifest } from '@loom-studio/extension-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

const activeHosts: Array<{ host: ReturnType<typeof createExtensionHost>; documents: ReturnType<typeof createInMemoryDocumentStore> }> = []

afterEach(async () => {
  for (const active of activeHosts.splice(0).reverse()) {
    await active.host.disposeAll()
    await active.documents.close()
  }
})

describe('Extension connection and network host APIs', () => {
  it('exposes connection sessions, proxied fetch, and provider endpoint requests', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const connectionList = vi.fn(async () => [])
    const connectionUse = vi.fn(async (_input, _signal, operation) => await operation({
      profile: {
        id: 'profile-1',
        packageId: 'example.connections',
        connectionId: 'revnovel',
        displayName: 'Revnovel',
        config: { baseUrl: 'https://revnovel.example/core/v1' },
        credentialConfigured: true,
        authKind: 'fields',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      credential: { apiKey: 'sk-test' },
      updateCredential: async () => undefined,
    }))
    const extensionFetch = vi.fn(async () => new Response('network-ok', { status: 200 }))
    const requestProviderEndpoint = vi.fn(async () => ({
      providerProfileId: 'profile-1',
      status: 200,
      ok: true,
      body: { data: [] },
    }))
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name, ownerPackageId, ownerModuleId, handler, ownerInstanceId, dispose: () => undefined,
      }),
      extensionConnections: { list: connectionList, use: connectionUse },
      extensionFetch,
      requestProviderEndpoint,
    })
    activeHosts.push({ host, documents })

    const observed: unknown[] = []
    const manifest: ExtensionManifest = {
      manifestVersion: 3,
      id: 'example.connections',
      version: '1.0.0',
      displayName: 'Connections',
      engines: { studio: '^0.1.0' },
      contributes: {
        connections: [{
          id: 'revnovel',
          label: 'Revnovel',
          category: 'model-endpoint',
          allowMultiple: false,
          configFields: [{ id: 'baseUrl', label: 'Base URL', type: 'url', required: true }],
          auth: {
            kind: 'fields',
            fields: [{ id: 'apiKey', label: 'API Key', type: 'secret', required: true }],
          },
        }],
      },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: {
          'connections.use': true,
          'network.fetch': true,
          'ai.provider.read': true,
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      load: async () => ({
        async activate(context) {
          observed.push(await context.connections.list('revnovel'))
          observed.push(await context.connections.use({ connectionId: 'revnovel' }, async session => ({
            credential: session.credential.apiKey,
            config: session.profile.config,
          })))
          const response = await context.network.fetch('https://example.test/data', { headers: { accept: 'application/json' } })
          observed.push(await response.text())
          observed.push(await context.ai.requestProviderEndpoint({
            providerProfileId: 'profile-1',
            method: 'GET',
            path: '/v1/models',
          }))
        },
      }),
    })

    expect((await host.activate('example.connections', 'server')).state).toBe('active')
    expect(observed).toEqual([
      [],
      { credential: 'sk-test', config: { baseUrl: 'https://revnovel.example/core/v1' } },
      'network-ok',
      { providerProfileId: 'profile-1', status: 200, ok: true, body: { data: [] } },
    ])
    expect(connectionList).toHaveBeenCalledWith(
      'example.connections',
      { kind: 'global' },
      'revnovel',
    )
    expect(connectionUse).toHaveBeenCalledOnce()
    expect(extensionFetch).toHaveBeenCalledWith(
      'https://example.test/data',
      expect.objectContaining({ headers: { accept: 'application/json' } }),
      expect.objectContaining({ packageId: 'example.connections', moduleId: 'server' }),
    )
    expect(requestProviderEndpoint).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: 'profile-1', method: 'GET', path: '/v1/models' }),
      expect.objectContaining({ packageId: 'example.connections', moduleId: 'server' }),
    )
  })
})
