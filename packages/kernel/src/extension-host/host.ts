import { createId, type JsonValue } from '@loom-studio/shared'
import { extensionInstallationId, type ExtensionInstallationTarget } from '@loom-studio/extension-sdk'
import {
  type ExtensionHost,
  type ExtensionHostOptions,
  type ExtensionInstance,
  type ExtensionModuleRecord,
  type ExtensionModuleSummary,
} from './types.js'
import { parseExtensionManifest, readManifest, serverModules, contributionCounts } from './manifest.js'
import { moduleKey } from './storage.js'
import { createServerHookRegistry, emptyHookCapabilityGrant } from './hooks.js'
import {
  createContext,
  createExtensionScope,
  disposeFailedActivation,
  hasContributionMismatch,
  isLiveInstance,
  loadServerModule,
  reportDiagnostic,
  stopInstance,
  toSummary,
} from './instance.js'

export function createExtensionHost(options: ExtensionHostOptions): ExtensionHost & Required<Pick<ExtensionHost, 'registerModule'>> {
  const records = new Map<string, ExtensionModuleRecord>()
  const hookRegistry = createServerHookRegistry()

  return {
    registerModule: input => {
      const manifest = parseExtensionManifest(structuredClone(input.manifest))
      const moduleManifest = serverModules(manifest).find(module => module.id === input.moduleId)
      if (!moduleManifest) throw new Error(`Server module not found: ${input.moduleId}`)
      const target: ExtensionInstallationTarget = structuredClone(input.target ?? { kind: 'global' as const })
      const key = installedModuleKey(manifest.id, moduleManifest.id, target)
      const previous = records.get(key)
      if (previous?.instance && isLiveInstance(previous.instance.state)) {
        throw new Error(`Cannot replace active extension module: ${key}`)
      }
      const record: ExtensionModuleRecord = {
        kind: input.kind ?? 'extension',
        target,
        directory: '',
        packageManifest: manifest,
        moduleManifest,
        state: 'manifestValidated',
        load: input.load,
        grantCapabilities: input.grantCapabilities ? {
          ...(input.grantCapabilities.events !== undefined ? { events: [...input.grantCapabilities.events] } : {}),
          ...(input.grantCapabilities.assets !== undefined ? { assets: [...input.grantCapabilities.assets] } : {}),
          ...(input.grantCapabilities.hooks !== undefined ? { hooks: {
            handle: [...input.grantCapabilities.hooks.handle],
            invoke: [...input.grantCapabilities.hooks.invoke],
            define: [...input.grantCapabilities.hooks.define],
          } } : {}),
        } : undefined,
        transformContext: input.transformContext,
      }
      records.set(key, record)
      return toSummary(record)
    },
    discover: async (directory, target = { kind: 'global' }) => {
      const manifest = readManifest(directory)
      const summaries: ExtensionModuleSummary[] = []
      for (const moduleManifest of serverModules(manifest)) {
        const key = installedModuleKey(manifest.id, moduleManifest.id, target)
        const previous = records.get(key)
        // Invariant: Re-discovering an active extension module is forbidden to prevent tearing live runtime states.
        if (previous?.instance && isLiveInstance(previous.instance.state)) {
          throw new Error(`Cannot rediscover active extension module: ${key}`)
        }
        const record: ExtensionModuleRecord = {
          kind: 'extension',
          target: structuredClone(target),
          directory,
          packageManifest: manifest,
          moduleManifest,
          state: 'manifestValidated',
          instance: previous?.instance,
        }
        records.set(key, record)
        summaries.push(toSummary(record))
      }
      options.logger?.info(`${manifest.id} discovered`, {
        event: 'extension.discovered',
        extension: { packageId: manifest.id, runtime: 'server', ...(target.kind === 'card' ? { installationId: extensionInstallationId(manifest.id, target) } : {}) },
        data: {
          packageId: manifest.id,
          version: manifest.version,
          serverModuleCount: summaries.length,
          outcome: 'completed',
          detail: `v${manifest.version} · ${summaries.length} server modules`,
        },
      })
      return summaries
    },

    activate: (packageId, moduleId, target = { kind: 'global' }) => activateRecord(packageId, moduleId, records, options, target, hookRegistry),

    activateAll: async () => {
      const summaries: ExtensionModuleSummary[] = []
      for (const record of [...records.values()].sort(compareRecords)) {
        summaries.push(await activateRecord(record.packageManifest.id, record.moduleManifest.id, records, options, record.target, hookRegistry))
      }
      return summaries
    },

    reload: async (packageId, moduleId, target = { kind: 'global' }) => {
      const record = records.get(installedModuleKey(packageId, moduleId, target))
      if (!record) throw new Error(`Extension module not found: ${moduleKey(packageId, moduleId)}`)
      const instanceId = record.instance?.instanceId
      await stopInstance(record, options)
      await dispatchHostHook(hookRegistry, options, 'loom.extension.disposed', target, {
        packageId, moduleId, ...(instanceId ? { instanceId } : {}),
      })
      return activateRecord(packageId, moduleId, records, options, target, hookRegistry)
    },

    dispose: async (packageId, moduleId, target = { kind: 'global' }) => {
      const key = moduleKey(packageId, moduleId)
      const record = records.get(installedModuleKey(packageId, moduleId, target))
      if (!record) return
      const instanceId = record.instance?.instanceId
      try {
        await stopInstance(record, options)
      } finally {
        record.state = 'disabled'
        await dispatchHostHook(hookRegistry, options, 'loom.extension.disposed', target, {
          packageId, moduleId, ...(instanceId ? { instanceId } : {}),
        })
        options.logger?.info(`${key} disposed`, {
          event: 'extension.disposed',
          extension: {
            packageId,
            moduleId,
            runtime: 'server',
            ...(target.kind === 'card' ? { installationId: extensionInstallationId(packageId, target) } : {}),
            ...(record.instance ? { instanceId: record.instance.instanceId } : {}),
          },
          data: {
            packageId,
            moduleId,
            ...(record.instance ? { instanceId: record.instance.instanceId } : {}),
            state: record.instance?.state ?? record.state,
            outcome: record.instance?.state === 'dispose_failed' ? 'failed' : 'completed',
            detail: `state ${record.instance?.state ?? record.state}`,
          },
        })
      }
    },

    forget: async (packageId, moduleId, target = { kind: 'global' }) => {
      await stopAndForgetRecord(packageId, moduleId, records, options, target, hookRegistry)
    },

    // Invariant: Disposes active extensions in reverse registration order; aggregates all teardown errors.
    disposeAll: async () => {
      const errors: unknown[] = []
      for (const record of [...records.values()].reverse()) {
        if (!record.instance || !isLiveInstance(record.instance.state)) continue
        const instanceId = record.instance.instanceId
        try {
          await stopInstance(record, options)
        } catch (error) {
          errors.push(error)
        }
        record.state = 'disabled'
        await dispatchHostHook(hookRegistry, options, 'loom.extension.disposed', record.target, {
          packageId: record.packageManifest.id,
          moduleId: record.moduleManifest.id,
          instanceId,
        })
      }
      if (errors.length > 0) throw new AggregateError(errors, 'One or more extensions failed to dispose')
    },

    list: listOptions => [...records.values()]
      .filter(record => listOptions?.includeScripts === true || (record.kind ?? 'extension') !== 'script')
      .map(toSummary),
    diagnostics: (packageId, moduleId) => options.diagnostics.list({ packageId, moduleId }),
  }
}

function normalizeHookGrant(grant: { handle: readonly string[]; invoke: readonly string[]; define: readonly string[] }) {
  return {
    handle: [...new Set(grant.handle)],
    invoke: [...new Set(grant.invoke)],
    define: [...new Set(grant.define)],
  }
}

async function stopAndForgetRecord(
  packageId: string,
  moduleId: string,
  records: Map<string, ExtensionModuleRecord>,
  options: ExtensionHostOptions,
  target: ExtensionInstallationTarget,
  hookRegistry: ReturnType<typeof createServerHookRegistry>,
): Promise<void> {
  const key = installedModuleKey(packageId, moduleId, target)
  const record = records.get(key)
  if (!record) return
  const instanceId = record.instance?.instanceId
  try {
    await stopInstance(record, options)
  } finally {
    records.delete(key)
    await dispatchHostHook(hookRegistry, options, 'loom.extension.disposed', target, {
      packageId, moduleId, ...(instanceId ? { instanceId } : {}),
    })
  }
}

/**
 * Activates an extension module inside an isolated AsyncLocalStorage scope.
 * Failure semantics: On activation error, triggers disposeFailedActivation immediately to eliminate orphaned resources.
 */
async function activateRecord(
  packageId: string,
  moduleId: string,
  records: Map<string, ExtensionModuleRecord>,
  options: ExtensionHostOptions,
  target: ExtensionInstallationTarget,
  hookRegistry: ReturnType<typeof createServerHookRegistry>,
): Promise<ExtensionModuleSummary> {
  const key = moduleKey(packageId, moduleId)
  const record = records.get(installedModuleKey(packageId, moduleId, target))
  if (!record) throw new Error(`Extension module not found: ${key}`)
  if (record.instance && isLiveInstance(record.instance.state)) {
    throw new Error(`Extension module already active: ${key}`)
  }

  const startedAt = performance.now()
  const instanceId = createId('extinst')
  const extension = { packageId, moduleId, instanceId, runtime: 'server' as const,
    ...(target.kind === 'card' ? { installationId: extensionInstallationId(packageId, target) } : {}) }
  const instance: ExtensionInstance = {
    instanceId,
    state: 'created',
    scope: createExtensionScope(instanceId),
    registeredRpcNames: new Set(),
    registeredEventNames: new Set(),
    registeredAiProviderIds: new Set(),
    registeredAgentToolIds: new Set(),
    grantedEventCapabilities: [...new Set(
      record.grantCapabilities
        ? (record.grantCapabilities.events ?? [])
        : (options.grantEventCapabilities?.(record.packageManifest, record.moduleManifest, structuredClone(record.target)) ?? []),
    )],
    grantedAssetCapabilities: [...new Set(
      record.grantCapabilities
        ? (record.grantCapabilities.assets ?? [])
        : (options.grantAssetCapabilities?.(record.packageManifest, record.moduleManifest, structuredClone(record.target)) ?? []),
    )],
    grantedHookCapabilities: normalizeHookGrant(
      record.grantCapabilities?.hooks
        ?? options.grantHookCapabilities?.(record.packageManifest, record.moduleManifest, structuredClone(record.target))
        ?? emptyHookCapabilityGrant(),
    ),
  }
  record.instance = instance
  record.state = 'activating'
  instance.state = 'activating'
  options.logger?.info(`${key} activation started`, {
    event: 'extension.activation.started',
    extension,
    data: {
      packageId,
      moduleId,
      instanceId,
      version: record.packageManifest.version,
      state: instance.state,
      outcome: 'running',
      detail: `v${record.packageManifest.version}`,
    },
  })

  try {
    const module = await loadServerModule(record, instanceId, options)
    record.state = 'loaded'
    await instance.scope.run(() => {
      const baseContext = createContext(record, instance, options, hookRegistry)
      const activationContext = record.transformContext ? record.transformContext(baseContext) : baseContext
      return module.activate(activationContext)
    })
    // Boundary: Compares runtime contribution registrations against manifest; degrades state on discrepancy.
    const mismatched = hasContributionMismatch(record, instance, options)
    instance.state = mismatched ? 'degraded' : 'active'
    record.state = instance.state
    const durationMs = elapsedMs(startedAt)
    options.logger?.info(`${key} activation completed`, {
      event: 'extension.activation.completed',
      extension,
      data: {
        packageId,
        moduleId,
        instanceId,
        version: record.packageManifest.version,
        state: instance.state,
        durationMs,
        contributions: contributionCounts(record.moduleManifest),
        outcome: 'completed',
        detail: `state ${record.state}`,
      },
    })
    await dispatchHostHook(hookRegistry, options, 'loom.extension.activated', target, {
      packageId,
      moduleId,
      instanceId,
      version: record.packageManifest.version,
      state: instance.state,
    })
  } catch (error) {
    instance.state = 'activation_failed'
    record.state = 'disabled'
    reportDiagnostic(options.diagnostics, record, instanceId, {
      severity: 'error',
      code: 'extension.activation_failed',
      message: error instanceof Error ? error.message : String(error),
      source: 'extension-host',
    })
    await disposeFailedActivation(record, options)
    const durationMs = elapsedMs(startedAt)
    options.logger?.error(`${key} activation failed`, {
      event: 'extension.activation.failed',
      extension,
      data: {
        packageId,
        moduleId,
        instanceId,
        version: record.packageManifest.version,
        state: instance.state,
        durationMs,
        outcome: 'failed',
        detail: `state ${instance.state}`,
        failureType: readSafeFailureType(error),
      },
    })
  }

  return toSummary(record)
}

function elapsedMs(startedAt: number): number {
  return Number((performance.now() - startedAt).toFixed(2))
}

const safeFailureTypes = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'])

function readSafeFailureType(error: unknown): string {
  return error instanceof Error && safeFailureTypes.has(error.name) ? error.name : 'Error'
}

async function dispatchHostHook(
  hookRegistry: ReturnType<typeof createServerHookRegistry>,
  options: ExtensionHostOptions,
  hookId: string,
  target: ExtensionInstallationTarget,
  payload: JsonValue,
): Promise<void> {
  try {
    await hookRegistry.dispatchHost({ hookId, version: 1, payload }, { target })
  } catch (error) {
    options.logger?.warn?.('Extension host Hook dispatch failed', {
      event: 'extension.hook.dispatch_failed',
      data: {
        hookId,
        message: error instanceof Error ? error.message : String(error),
      },
    })
  }
}

function compareRecords(left: ExtensionModuleRecord, right: ExtensionModuleRecord): number {
  return installedModuleKey(left.packageManifest.id, left.moduleManifest.id, left.target)
    .localeCompare(installedModuleKey(right.packageManifest.id, right.moduleManifest.id, right.target))
}

function installedModuleKey(packageId: string, moduleId: string, target: ExtensionInstallationTarget): string {
  return JSON.stringify([extensionInstallationId(packageId, target), moduleId])
}
