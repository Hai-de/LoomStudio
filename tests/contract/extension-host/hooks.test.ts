import { createInMemoryDiagnosticsRegistry } from '@loom-studio/kernel/diagnostics'
import { createInMemoryDocumentStore } from '@loom-studio/kernel/document-store'
import { createExtensionHost } from '@loom-studio/kernel/extension-host'
import type {
  ExtensionHookInvocationResult,
  ExtensionRpcHandler,
  ExtensionManifest,
  JsonValue,
  ServerExtensionModule,
} from '@loom-studio/extension-sdk'
import { afterEach, describe, expect, it } from 'vitest'

const activeHosts: Array<{ host: ReturnType<typeof createExtensionHost>; documents: ReturnType<typeof createInMemoryDocumentStore> }> = []

afterEach(async () => {
  for (const active of activeHosts.splice(0).reverse()) {
    await active.host.disposeAll()
    await active.documents.close()
  }
})

describe('server Extension Hook registry', () => {
  it('registers an observe contract and handler, validates payload, and reports outcomes', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name,
        ownerPackageId,
        ownerModuleId,
        handler,
        ownerInstanceId,
        dispose: () => undefined,
      }),
    })
    activeHosts.push({ host, documents })

    const payloads: JsonValue[] = []
    let invocation: ExtensionHookInvocationResult | undefined
    let contextForDispose: Parameters<ServerExtensionModule['activate']>[0] | undefined
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.hook-owner',
      version: '1.0.0',
      displayName: 'Hook owner',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: {
          'hooks.define': ['example.hook-owner.*'],
          'hooks.handle': ['example.hook-owner.*'],
          'hooks.invoke': ['example.hook-owner.*'],
        },
        contributes: {
          hookPoints: [{
            id: 'example.hook-owner.observed',
            version: 1,
            mode: 'observe',
            title: 'Observed',
            stability: 'experimental',
            visibility: 'public',
            invocableBy: 'owner',
            inputSchema: {
              type: 'object',
              properties: { value: { type: 'integer' } },
              required: ['value'],
              additionalProperties: false,
            },
            observationMode: 'sequential',
          }],
          hookHandlers: [{
            hookId: 'example.hook-owner.observed',
            version: 1,
            key: 'observer',
          }],
        },
      }],
    }
    const loaded: ServerExtensionModule = {
      async activate(context) {
        contextForDispose = context
        context.hooks.define(manifest.modules![0]!.contributes!.hookPoints![0]!)
        context.hooks.register({
          hookId: 'example.hook-owner.observed',
          version: 1,
          key: 'observer',
          handler: async payload => {
            payloads.push(payload)
          },
        })
        invocation = await context.hooks.invoke({
          hookId: 'example.hook-owner.observed',
          version: 1,
          payload: { value: 7 },
        })
      },
    }

    host.registerModule({
      manifest,
      moduleId: 'server',
      load: async () => loaded,
      grantCapabilities: {
        hooks: {
          define: ['example.hook-owner.*'],
          handle: ['example.hook-owner.*'],
          invoke: ['example.hook-owner.*'],
        },
      },
    })
    const summary = await host.activate('example.hook-owner', 'server')
    expect(summary.state).toBe('active')
    expect(payloads).toEqual([{ value: 7 }])
    expect(invocation).toMatchObject({
      status: 'completed',
      hookId: 'example.hook-owner.observed',
      handlers: [{ handlerKey: 'observer', status: 'completed' }],
    })

    await host.dispose('example.hook-owner', 'server')
    await expect(contextForDispose!.hooks.invoke({
      hookId: 'example.hook-owner.observed',
      version: 1,
      payload: { value: 8 },
    })).rejects.toThrow()
  })

  it('dispatches built-in Host lifecycle Hooks to declared observe handlers', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name,
        ownerPackageId,
        ownerModuleId,
        handler,
        ownerInstanceId,
        dispose: () => undefined,
      }),
    })
    activeHosts.push({ host, documents })
    const observed: JsonValue[] = []
    const disposed: JsonValue[] = []
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.lifecycle-hook',
      version: '1.0.0',
      displayName: 'Lifecycle Hook',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.handle': ['loom.*'] },
        contributes: {
          hookHandlers: [
            { hookId: 'loom.extension.activated', version: 1, key: 'lifecycle-observer' },
            { hookId: 'loom.extension.disposed', version: 1, key: 'dispose-observer' },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { handle: ['loom.*'], invoke: [], define: [] } },
      load: async () => ({
        async activate(context) {
          context.hooks.register({
            hookId: 'loom.extension.activated',
            version: 1,
            key: 'lifecycle-observer',
            handler: payload => { observed.push(payload) },
          })
          context.hooks.register({
            hookId: 'loom.extension.disposed',
            version: 1,
            key: 'dispose-observer',
            handler: payload => { disposed.push(payload) },
          })
          const contracts = await context.hooks.list({ hookId: 'loom.extension.activated' })
          expect(contracts).toHaveLength(1)
          expect(contracts[0]?.contract.source).toEqual({ kind: 'host', id: 'kernel' })
        },
      }),
    })

    const summary = await host.activate('example.lifecycle-hook', 'server')
    expect(summary.state).toBe('active')
    expect(observed).toEqual([{
      packageId: 'example.lifecycle-hook',
      moduleId: 'server',
      instanceId: expect.any(String),
      version: '1.0.0',
      state: 'active',
    }])
    await host.dispose('example.lifecycle-hook', 'server')
    expect(disposed).toEqual([{
      packageId: 'example.lifecycle-hook',
      moduleId: 'server',
      instanceId: expect.any(String),
    }])
  })

  it('dispatches host RPC lifecycle Hooks around registered Server RPC handlers', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    let invokeRpc: ExtensionRpcHandler | undefined
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => {
        invokeRpc = handler
        return { name, ownerPackageId, ownerModuleId, handler, ownerInstanceId, dispose: () => undefined }
      },
    })
    activeHosts.push({ host, documents })
    const invoked: JsonValue[] = []
    const completed: JsonValue[] = []
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.rpc-hook',
      version: '1.0.0',
      displayName: 'RPC Hook',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.handle': ['loom.*'] },
        contributes: {
          rpc: [{ name: 'example.rpc-hook.run' }],
          hookHandlers: [
            { hookId: 'loom.rpc.invoked', version: 1, key: 'rpc-invoked' },
            { hookId: 'loom.rpc.completed', version: 1, key: 'rpc-completed' },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { handle: ['loom.*'], invoke: [], define: [] } },
      load: async () => ({
        async activate(context) {
          context.hooks.register({ hookId: 'loom.rpc.invoked', version: 1, key: 'rpc-invoked', handler: payload => { invoked.push(payload) } })
          context.hooks.register({ hookId: 'loom.rpc.completed', version: 1, key: 'rpc-completed', handler: payload => { completed.push(payload) } })
          context.rpc.register('example.rpc-hook.run', async () => ({ ok: true }))
        },
      }),
    })

    expect((await host.activate('example.rpc-hook', 'server')).state).toBe('active')
    await expect(invokeRpc!({}, { correlationId: 'corr-rpc', callId: 'call-rpc', packageId: 'example.rpc-hook', moduleId: 'server', instanceId: 'test-instance' })).resolves.toEqual({ ok: true })
    expect(invoked).toEqual([expect.objectContaining({
      method: 'example.rpc-hook.run',
      packageId: 'example.rpc-hook',
      moduleId: 'server',
      correlationId: 'corr-rpc',
      callId: 'call-rpc',
    })])
    expect(completed).toEqual([expect.objectContaining({
      method: 'example.rpc-hook.run',
      outcome: 'success',
      durationMs: expect.any(Number),
    })])
  })

  it('exposes read-only Server History with installation Target provenance', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const historyOwners: Array<{ packageId: string; moduleId: string; target: unknown }> = []
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name,
        ownerPackageId,
        ownerModuleId,
        handler,
        ownerInstanceId,
        dispose: () => undefined,
      }),
      projectExtensionHistory: async (input, owner) => {
        historyOwners.push({ packageId: owner.packageId, moduleId: owner.moduleId, target: owner.target })
        return { phase: input.phase, entries: [{ text: 'history' }] }
      },
      extractExtensionHistory: async (input, owner) => {
        historyOwners.push({ packageId: owner.packageId, moduleId: owner.moduleId, target: owner.target })
        return { extractorId: input.extractorId, value: 'extracted' }
      },
    })
    activeHosts.push({ host, documents })
    let projected: JsonValue | undefined
    let extracted: JsonValue | undefined
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.history-reader',
      version: '1.0.0',
      displayName: 'History reader',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'history.read': true },
      }],
    }

    host.registerModule({
      manifest,
      moduleId: 'server',
      load: async () => ({
        async activate(context) {
          projected = await context.history.project({
            source: { kind: 'narrative', timelineId: 'timeline-1', branchId: 'branch-1' },
            phase: 'display',
          })
          extracted = await context.history.extract({
            source: { kind: 'agent-session', sessionId: 'session-1' },
            extractorId: 'example.extractor',
          })
        },
      }),
    })
    const summary = await host.activate('example.history-reader', 'server')

    expect(summary.state).toBe('active')
    expect(projected).toEqual({ phase: 'display', entries: [{ text: 'history' }] })
    expect(extracted).toEqual({ extractorId: 'example.extractor', value: 'extracted' })
    expect(historyOwners).toEqual([
      { packageId: 'example.history-reader', moduleId: 'server', target: { kind: 'global' } },
      { packageId: 'example.history-reader', moduleId: 'server', target: { kind: 'global' } },
    ])
  })

  it('rejects an undeclared handler and keeps the module activation failed', async () => {
    const documents = createInMemoryDocumentStore()
    const diagnostics = createInMemoryDiagnosticsRegistry()
    const host = createExtensionHost({
      documents,
      diagnostics,
      callRpc: async () => { throw new Error('unused') },
      registerRpc: (name, ownerPackageId, ownerModuleId, handler, ownerInstanceId) => ({
        name,
        ownerPackageId,
        ownerModuleId,
        handler,
        ownerInstanceId,
        dispose: () => undefined,
      }),
    })
    activeHosts.push({ host, documents })
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.undeclared-hook',
      version: '1.0.0',
      displayName: 'Undeclared Hook',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.handle': ['*'] },
      }],
    }

    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { handle: ['*'], invoke: [], define: [] } },
      load: async () => ({
        async activate(context) {
          context.hooks.register({
            hookId: 'example.undeclared-hook.observed',
            version: 1,
            key: 'undeclared',
            handler: () => undefined,
          })
        },
      }),
    })
    const summary = await host.activate('example.undeclared-hook', 'server')
    expect(summary.instance?.state).toBe('activation_failed')
  })
})
