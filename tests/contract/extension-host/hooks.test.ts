import { createInMemoryDiagnosticsRegistry } from '@loom-studio/kernel/diagnostics'
import { createInMemoryDocumentStore } from '@loom-studio/kernel/document-store'
import { createExtensionHost } from '@loom-studio/kernel/extension-host'
import type {
  ExtensionHookDefinition,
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

  it('runs transform Hooks sequentially and returns the transformed JSON value', async () => {
    const { host } = createHookTestHost()
    let invocation: ExtensionHookInvocationResult | undefined
    const definition: ExtensionHookDefinition = {
      id: 'example.mode.transform',
      version: 1,
      mode: 'transform',
      title: 'Transform payload',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'owner',
      inputSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      resultSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      errorPolicy: 'fail-closed',
    }
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.mode',
      version: '1.0.0',
      displayName: 'Mode Hooks',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.define': ['example.mode.*'], 'hooks.handle': ['example.mode.*'], 'hooks.invoke': ['example.mode.*'] },
        contributes: {
          hookPoints: [definition],
          hookHandlers: [
            { hookId: definition.id, version: 1, key: 'add', suggestedOrder: 10 },
            { hookId: definition.id, version: 1, key: 'multiply', suggestedOrder: 20 },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { define: ['example.mode.*'], handle: ['example.mode.*'], invoke: ['example.mode.*'] } },
      load: async () => ({
        async activate(context) {
          context.hooks.define(definition)
          context.hooks.register({
            hookId: definition.id, version: 1, key: 'add', suggestedOrder: 10,
            handler: payload => ({ value: (payload as { value: number }).value + 1 }),
          })
          context.hooks.register({
            hookId: definition.id, version: 1, key: 'multiply', suggestedOrder: 20,
            handler: payload => ({ value: (payload as { value: number }).value * 2 }),
          })
          invocation = await context.hooks.invoke({ hookId: definition.id, version: 1, payload: { value: 1 } })
        },
      }),
    })
    expect((await host.activate('example.mode', 'server')).state).toBe('active')
    expect(invocation).toMatchObject({
      status: 'completed',
      value: { value: 4 },
      handlers: [{ handlerKey: 'add', status: 'completed' }, { handlerKey: 'multiply', status: 'completed' }],
    })
  })

  it('runs guard Hooks until one denies and returns the denial reason', async () => {
    const { host } = createHookTestHost()
    let invocation: ExtensionHookInvocationResult | undefined
    const definition: ExtensionHookDefinition = {
      id: 'example.mode.guard',
      version: 1,
      mode: 'guard',
      title: 'Guard payload',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'owner',
      inputSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      errorPolicy: 'fail-closed',
    }
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.mode',
      version: '1.0.0',
      displayName: 'Mode Hooks',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.define': ['example.mode.*'], 'hooks.handle': ['example.mode.*'], 'hooks.invoke': ['example.mode.*'] },
        contributes: {
          hookPoints: [definition],
          hookHandlers: [
            { hookId: definition.id, version: 1, key: 'allow', suggestedOrder: 10 },
            { hookId: definition.id, version: 1, key: 'deny', suggestedOrder: 20 },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { define: ['example.mode.*'], handle: ['example.mode.*'], invoke: ['example.mode.*'] } },
      load: async () => ({
        async activate(context) {
          context.hooks.define(definition)
          context.hooks.register({
            hookId: definition.id, version: 1, key: 'allow', suggestedOrder: 10,
            handler: () => ({ decision: 'allow' }),
          })
          context.hooks.register({
            hookId: definition.id, version: 1, key: 'deny', suggestedOrder: 20,
            handler: () => ({ decision: 'deny', reason: 'blocked by policy' }),
          })
          invocation = await context.hooks.invoke({ hookId: definition.id, version: 1, payload: { value: 7 } })
        },
      }),
    })
    expect((await host.activate('example.mode', 'server')).state).toBe('active')
    expect(invocation).toMatchObject({
      status: 'denied',
      reason: 'blocked by policy',
      handlers: [{ handlerKey: 'allow', status: 'completed' }, { handlerKey: 'deny', status: 'denied', reason: 'blocked by policy' }],
    })
  })

  it('runs a single action Handler and rejects a second registration', async () => {
    const { host } = createHookTestHost()
    let invocation: ExtensionHookInvocationResult | undefined
    let secondRegistrationError: string | undefined
    const definition: ExtensionHookDefinition = {
      id: 'example.mode.action',
      version: 1,
      mode: 'action',
      title: 'Action service',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'owner',
      inputSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      errorPolicy: 'fail-closed',
      maxHandlers: 1,
    }
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.mode',
      version: '1.0.0',
      displayName: 'Mode Hooks',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.define': ['example.mode.*'], 'hooks.handle': ['example.mode.*'], 'hooks.invoke': ['example.mode.*'] },
        contributes: {
          hookPoints: [definition],
          hookHandlers: [
            { hookId: definition.id, version: 1, key: 'first' },
            { hookId: definition.id, version: 1, key: 'second' },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { define: ['example.mode.*'], handle: ['example.mode.*'], invoke: ['example.mode.*'] } },
      load: async () => ({
        async activate(context) {
          context.hooks.define(definition)
          context.hooks.register({ hookId: definition.id, version: 1, key: 'first', handler: () => ({ ok: true }) })
          try {
            context.hooks.register({ hookId: definition.id, version: 1, key: 'second', handler: () => ({ ok: false }) })
          } catch (error) {
            secondRegistrationError = error instanceof Error ? error.message : String(error)
          }
          invocation = await context.hooks.invoke({ hookId: definition.id, version: 1, payload: { value: 7 } })
        },
      }),
    })
    expect((await host.activate('example.mode', 'server')).state).toBe('active')
    expect(secondRegistrationError).toContain('Hook handler limit reached (1)')
    expect(invocation).toMatchObject({ status: 'completed', value: { ok: true } })
  })

  it('applies fail-open error policies for transform and guard Hooks', async () => {
    const { host } = createHookTestHost()
    let transformed: ExtensionHookInvocationResult | undefined
    let guarded: ExtensionHookInvocationResult | undefined
    const transform: ExtensionHookDefinition = {
      id: 'example.open.transform',
      version: 1,
      mode: 'transform',
      title: 'Fail-open transform',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'owner',
      inputSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      resultSchema: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
      errorPolicy: 'fail-open',
    }
    const guard: ExtensionHookDefinition = {
      id: 'example.open.guard',
      version: 1,
      mode: 'guard',
      title: 'Fail-open guard',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'owner',
      inputSchema: { type: 'object' },
      errorPolicy: 'fail-open',
    }
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.open',
      version: '1.0.0',
      displayName: 'Open mode Hooks',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.define': ['example.open.*'], 'hooks.handle': ['example.open.*'], 'hooks.invoke': ['example.open.*'] },
        contributes: {
          hookPoints: [transform, guard],
          hookHandlers: [
            { hookId: transform.id, version: 1, key: 'valid', suggestedOrder: 10 },
            { hookId: transform.id, version: 1, key: 'broken', suggestedOrder: 20 },
            { hookId: guard.id, version: 1, key: 'broken' },
          ],
        },
      }],
    }
    host.registerModule({
      manifest,
      moduleId: 'server',
      grantCapabilities: { hooks: { define: ['example.open.*'], handle: ['example.open.*'], invoke: ['example.open.*'] } },
      load: async () => ({
        async activate(context) {
          context.hooks.define(transform)
          context.hooks.register({ hookId: transform.id, version: 1, key: 'valid', suggestedOrder: 10, handler: () => ({ value: 9 }) })
          context.hooks.register({ hookId: transform.id, version: 1, key: 'broken', suggestedOrder: 20, handler: () => { throw new Error('transform broke') } })
          transformed = await context.hooks.invoke({ hookId: transform.id, version: 1, payload: { value: 1 } })

          context.hooks.define(guard)
          context.hooks.register({ hookId: guard.id, version: 1, key: 'broken', handler: () => { throw new Error('guard broke') } })
          guarded = await context.hooks.invoke({ hookId: guard.id, version: 1, payload: {} })
        },
      }),
    })
    expect((await host.activate('example.open', 'server')).state).toBe('active')
    expect(transformed).toMatchObject({
      status: 'fallback',
      reason: 'transform broke',
      handlers: [{ handlerKey: 'valid', status: 'completed' }, { handlerKey: 'broken', status: 'failed' }],
    })
    expect(guarded).toMatchObject({
      status: 'completed',
      handlers: [{ handlerKey: 'broken', status: 'failed' }],
    })
  })

  it('denies document writes before the transaction when the guard rejects them', async () => {
    const { host, documents } = createHookTestHost()
    let blockedError: string | undefined
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.doc-guard',
      version: '1.0.0',
      displayName: 'Document guard',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './unused.js',
        capabilities: { 'hooks.handle': ['loom.*'] },
        contributes: {
          documentTypes: [{ type: 'example.doc-guard.note' }],
          hookHandlers: [{ hookId: 'loom.document.beforeWrite', version: 1, key: 'document-guard' }],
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
            hookId: 'loom.document.beforeWrite', version: 1, key: 'document-guard',
            handler: payload => (payload as { content?: { blocked?: boolean } }).content?.blocked
              ? { decision: 'deny', reason: 'blocked document' }
              : { decision: 'allow' },
          })
          try {
            await context.documents.write({
              id: 'example.doc-guard:blocked',
              type: 'example.doc-guard.note',
              content: { blocked: true },
              expectedVersion: 'new',
            })
          } catch (error) {
            blockedError = error instanceof Error ? error.message : String(error)
          }
          await context.documents.write({
            id: 'example.doc-guard:allowed',
            type: 'example.doc-guard.note',
            content: { blocked: false },
            expectedVersion: 'new',
          })
        },
      }),
    })
    expect((await host.activate('example.doc-guard', 'server')).state).toBe('active')
    expect(blockedError).toBe('blocked document')
    expect(await documents.get('example.doc-guard:blocked')).toBeNull()
    expect(await documents.get('example.doc-guard:allowed')).not.toBeNull()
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
    const guardCalls: JsonValue[] = []
    let rpcCalls = 0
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
            { hookId: 'loom.rpc.beforeDispatch', version: 1, key: 'rpc-guard' },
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
          context.hooks.register({
            hookId: 'loom.rpc.beforeDispatch', version: 1, key: 'rpc-guard',
            handler: payload => {
              guardCalls.push(payload)
              return (payload as { params?: { blocked?: boolean } }).params?.blocked
                ? { decision: 'deny', reason: 'blocked rpc' }
                : { decision: 'allow' }
            },
          })
          context.hooks.register({ hookId: 'loom.rpc.invoked', version: 1, key: 'rpc-invoked', handler: payload => { invoked.push(payload) } })
          context.hooks.register({ hookId: 'loom.rpc.completed', version: 1, key: 'rpc-completed', handler: payload => { completed.push(payload) } })
          context.rpc.register('example.rpc-hook.run', async () => { rpcCalls += 1; return { ok: true } })
        },
      }),
    })

    expect((await host.activate('example.rpc-hook', 'server')).state).toBe('active')
    await expect(invokeRpc!({}, { correlationId: 'corr-rpc', callId: 'call-rpc', packageId: 'example.rpc-hook', moduleId: 'server', instanceId: 'test-instance' })).resolves.toEqual({ ok: true })
    await expect(invokeRpc!({ blocked: true }, { correlationId: 'corr-denied', callId: 'call-denied', packageId: 'example.rpc-hook', moduleId: 'server', instanceId: 'test-instance' }))
      .rejects.toThrow('blocked rpc')
    expect(rpcCalls).toBe(1)
    expect(guardCalls).toHaveLength(2)
    expect(invoked).toHaveLength(1)
    expect(completed).toEqual([
      expect.objectContaining({ method: 'example.rpc-hook.run', outcome: 'success', durationMs: expect.any(Number) }),
      expect.objectContaining({ method: 'example.rpc-hook.run', outcome: 'denied', errorMessage: 'blocked rpc' }),
    ])
    expect(invoked).toEqual([expect.objectContaining({
      method: 'example.rpc-hook.run',
      packageId: 'example.rpc-hook',
      moduleId: 'server',
      correlationId: 'corr-rpc',
      callId: 'call-rpc',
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


function createHookTestHost(): { host: ReturnType<typeof createExtensionHost>; documents: ReturnType<typeof createInMemoryDocumentStore> } {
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
  return { host, documents }
}
