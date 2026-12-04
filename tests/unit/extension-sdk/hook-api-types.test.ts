import {
  extensionHookModes,
  isSupportedExtensionHookMode,
  supportedExtensionHookModes,
  type ExtensionAgentToolRegistrationOptions,
  type ExtensionHistoryApi,
  type ExtensionHookDefinition,
  type ExtensionHookHostApi,
  type ExtensionHookInvocationResult,
  type ExtensionHookRegistrationInput,
  type ExtensionManifest,
  type ExtensionObserveHookDefinition,
  type ExtensionObserveHookHandler,
} from '@loom-studio/extension-sdk'
import { describe, expect, it } from 'vitest'

describe('Host Hook API types', () => {
  it('exposes observe as the only V1 mode', () => {
    expect(extensionHookModes).toEqual(['observe', 'transform', 'guard', 'action'])
    expect(supportedExtensionHookModes).toEqual(['observe'])
    expect(isSupportedExtensionHookMode('observe')).toBe(true)
    expect(isSupportedExtensionHookMode('transform')).toBe(false)
  })

  it('constructs a V1 observe contract and manifest declaration', () => {
    const definition: ExtensionObserveHookDefinition = {
      id: 'loom.narrative.afterCommit',
      version: 1,
      mode: 'observe',
      title: 'Narrative committed',
      stability: 'experimental',
      visibility: 'public',
      invocableBy: 'host-only',
      observationMode: 'sequential',
      inputSchema: {
        type: 'object',
        properties: { nodeId: { type: 'string' } },
        required: ['nodeId'],
        additionalProperties: false,
      },
    }
    const contract: ExtensionHookDefinition = definition
    const handler: ExtensionObserveHookHandler = () => undefined
    const registration: ExtensionHookRegistrationInput = {
      hookId: definition.id,
      version: definition.version,
      key: 'example.narrative.observer',
      handler,
    }
    const manifest: ExtensionManifest = {
      manifestVersion: 2,
      id: 'example.hook-consumer',
      version: '1.0.0',
      displayName: 'Hook consumer',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/server.js',
        capabilities: {
          'hooks.handle': ['loom.*'],
          'hooks.define': ['example.hook-consumer.*'],
          'history.read': true,
        },
        contributes: {
          hookHandlers: [{ hookId: definition.id, version: 1, key: registration.key }],
          dynamicHookPoints: [{ selector: 'example.hook-consumer.*' }],
        },
      }],
    }

    expect(contract.mode).toBe('observe')
    expect(registration.handler).toBe(handler)
    expect(manifest.modules?.[0]?.capabilities?.['hooks.handle']).toEqual(['loom.*'])
    expect(manifest.modules?.[0]?.contributes?.dynamicHookPoints).toHaveLength(1)
  })

  it('keeps invocation and discovery results JSON-shaped and discriminated', () => {
    const result: ExtensionHookInvocationResult = {
      status: 'completed',
      invocationId: 'invoke-1',
      runtime: 'server',
      hookId: 'loom.narrative.afterCommit',
      hookVersion: 1,
      durationMs: 3,
      handlers: [{
        handlerKey: 'example.narrative.observer',
        packageId: 'example.hook-consumer',
        moduleId: 'server',
        instanceId: 'instance-1',
        runtime: 'server',
        status: 'completed',
      }],
    }
    const api = {} as ExtensionHookHostApi

    expect(result.status).toBe('completed')
    expect(api).toBeTypeOf('object')
  })

  it('exposes Server History and Agent Tool approval types', () => {
    const history: ExtensionHistoryApi = {
      project: async () => ({ entries: [] }),
      extract: async () => ({ value: null }),
    }
    const options: ExtensionAgentToolRegistrationOptions = {
      approve: async context => {
        const decision = await context.requestUserApproval({
          title: 'Run script?',
          message: 'Confirm the exact source hash before execution.',
          severity: 'warning',
          preview: { kind: 'text', content: 'export async function activate(api) {}' },
        })
        return decision
      },
    }

    expect(history).toBeTypeOf('object')
    expect(options.approve).toBeTypeOf('function')
  })
})
