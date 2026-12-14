import { createId, isRecord, validateJsonSchemaSubset, type JsonObject, type JsonValue } from '@loom-studio/shared'
import type { ExtensionLogWriter } from '@loom-studio/logging'
import {
  extensionStorageTokenPattern,
  isSupportedExtensionHookMode,
  type ExtensionDynamicHookHandlerContribution,
  type ExtensionDynamicHookPointContribution,
  type ExtensionHookCapabilityGrant,
  type ExtensionHookCaller,
  type ExtensionHookContract,
  type ExtensionHookDefineOptions,
  type ExtensionHookDefinition,
  type ExtensionGuardHookDecision,
  type ExtensionHookDescriptor,
  type ExtensionHookDiagnosticInput,
  type ExtensionHookError,
  type ExtensionHookErrorCode,
  type ExtensionHookHandler,
  type ExtensionHookHandlerContext,
  type ExtensionHookHandlerContribution,
  type ExtensionHookHandlerDescriptor,
  type ExtensionHookHandlerOutcome,
  type ExtensionHookInvokeInput,
  type ExtensionHookInvocationResult,
  type ExtensionHookPointContribution,
  type ExtensionHookRegistrationInput,
  type ExtensionRegistrationHandle,
  type ExtensionInstallationTarget,
} from '@loom-studio/extension-sdk'
import { assertExtensionHookId, extensionHookSelectorMatches } from '@loom-studio/extension-sdk'

export type ClientHookOwner = {
  packageId: string
  moduleId: string
  instanceId: string
  target: ExtensionInstallationTarget
  logger: ExtensionLogWriter
  signal: AbortSignal
  reportDiagnostic(input: ExtensionHookDiagnosticInput): void
  contributions: {
    hookPoints?: readonly ExtensionHookPointContribution[]
    hookHandlers?: readonly ExtensionHookHandlerContribution[]
    dynamicHookHandlers?: readonly ExtensionDynamicHookHandlerContribution[]
    dynamicHookPoints?: readonly ExtensionDynamicHookPointContribution[]
  }
  grant: ExtensionHookCapabilityGrant
}

type RegisteredContract = {
  owner: ClientHookOwner
  contract: ExtensionHookContract
}

type RegisteredHandler = {
  owner: ClientHookOwner
  hookId: string
  hookVersion: number
  key: string
  handler: ExtensionHookHandler
  suggestedOrder?: number
  metadata?: JsonObject
}

type HandlerExecution = {
  outcome: ExtensionHookHandlerOutcome
  value?: JsonValue
  decision?: ExtensionGuardHookDecision
}

type InvocationOptions = {
  caller?: ExtensionHookCaller
  signal?: AbortSignal
}

export type ClientHookRegistry = {
  define(owner: ClientHookOwner, input: ExtensionHookDefinition, options?: ExtensionHookDefineOptions): ExtensionRegistrationHandle
  register(owner: ClientHookOwner, input: ExtensionHookRegistrationInput): ExtensionRegistrationHandle
  invoke(owner: ClientHookOwner, input: ExtensionHookInvokeInput, options?: InvocationOptions): Promise<ExtensionHookInvocationResult>
  dispatchHost(input: ExtensionHookInvokeInput, options: { target: ExtensionInstallationTarget; signal?: AbortSignal; allowAbortedOwner?: boolean }): Promise<ExtensionHookInvocationResult>
  list(owner: ClientHookOwner, input?: { hookId?: string; includeHandlers?: boolean }): Promise<readonly ExtensionHookDescriptor[]>
}

export const builtInClientHookDefinitions: readonly ExtensionHookDefinition[] = [
  {
    id: 'loom.client.extensionActivated',
    version: 1,
    mode: 'observe',
    title: 'Client extension activated',
    description: 'A Client or Worker Extension Module instance completed activation.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        runtime: { type: 'string' },
        version: { type: 'string' },
        state: { type: 'string' },
      },
      required: ['packageId', 'moduleId', 'instanceId'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
  {
    id: 'loom.client.extensionDisposed',
    version: 1,
    mode: 'observe',
    title: 'Client extension disposed',
    description: 'A Client or Worker Extension Module instance was released.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        runtime: { type: 'string' },
      },
      required: ['packageId', 'moduleId'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
  {
    id: 'loom.client.notification.transform',
    version: 1,
    mode: 'transform',
    title: 'Client notification transform',
    description: 'A Client notification can be sanitized or rewritten before display.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        notification: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            message: { type: 'string' },
            description: { type: 'string' },
            level: { type: 'string', enum: ['info', 'success', 'warning', 'error', 'loading'] },
            persistent: { type: 'boolean' },
          },
          required: ['message'],
          additionalProperties: false,
        },
      },
      required: ['packageId', 'moduleId', 'notification'],
      additionalProperties: false,
    },
    resultSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        message: { type: 'string' },
        description: { type: 'string' },
        level: { type: 'string', enum: ['info', 'success', 'warning', 'error', 'loading'] },
        persistent: { type: 'boolean' },
      },
      required: ['message'],
      additionalProperties: false,
    },
    errorPolicy: 'fail-open',
  },
  {
    id: 'loom.client.renderer.mounted',
    version: 1,
    mode: 'observe',
    title: 'Client Renderer mounted',
    description: 'An Extension Renderer instance completed its mount call.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        rendererId: { type: 'string' },
        surface: { type: 'string' },
        instanceScope: { type: 'string' },
      },
      required: ['packageId', 'moduleId', 'rendererId'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
  {
    id: 'loom.client.renderer.disposed',
    version: 1,
    mode: 'observe',
    title: 'Client Renderer disposed',
    description: 'An Extension Renderer registration was released.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        rendererId: { type: 'string' },
        surface: { type: 'string' },
        instanceScope: { type: 'string' },
      },
      required: ['packageId', 'moduleId', 'rendererId'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
  {
    id: 'loom.client.command.beforeExecute',
    version: 1,
    mode: 'guard',
    title: 'Client Command before execute',
    description: 'A Client Command execution can be allowed or denied before the handler runs.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        commandId: { type: 'string' },
        sourceSurface: { type: 'string' },
        context: {},
      },
      required: ['packageId', 'moduleId', 'commandId'],
      additionalProperties: false,
    },
    errorPolicy: 'fail-closed',
  },
  {
    id: 'loom.client.command.invoked',
    version: 1,
    mode: 'observe',
    title: 'Client Command invoked',
    description: 'A Client Command handler is about to run.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        commandId: { type: 'string' },
        sourceSurface: { type: 'string' },
      },
      required: ['packageId', 'moduleId', 'commandId'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
  {
    id: 'loom.client.command.completed',
    version: 1,
    mode: 'observe',
    title: 'Client Command completed',
    description: 'A Client Command handler completed or failed.',
    stability: 'experimental',
    visibility: 'public',
    invocableBy: 'host-only',
    inputSchema: {
      type: 'object',
      properties: {
        packageId: { type: 'string' },
        moduleId: { type: 'string' },
        instanceId: { type: 'string' },
        commandId: { type: 'string' },
        sourceSurface: { type: 'string' },
        outcome: { type: 'string' },
        durationMs: { type: 'number' },
        errorMessage: { type: 'string' },
      },
      required: ['packageId', 'moduleId', 'commandId', 'outcome', 'durationMs'],
      additionalProperties: false,
    },
    observationMode: 'sequential',
  },
]

export function emptyHookCapabilityGrant(): ExtensionHookCapabilityGrant {
  return { handle: [], invoke: [], define: [] }
}

export function createClientHookRegistry(): ClientHookRegistry {
  const contracts = new Map<string, RegisteredContract>()
  const handlers = new Map<string, RegisteredHandler>()
  const hostContracts = new Map<string, ExtensionHookContract>(builtInClientHookDefinitions.map(definition => [
    definition.id,
    {
      ...definition,
      runtime: 'client',
      source: { kind: 'host', id: 'studio-client' },
    },
  ]))

  return {
    define: (owner, input, options) => {
      assertOwnerActive(owner)
      assertRuntimeDefinition(owner, input)
      const declared = owner.contributions.hookPoints?.find(point => point.id === input.id)
      let registration: 'declared' | 'dynamic'
      if (declared) {
        if (!jsonEquals(declared, input)) throw new Error(`Hook definition does not match manifest hookPoints: ${input.id}`)
        registration = 'declared'
      } else {
        if (!options?.runtimeSource?.id) throw new Error(`Dynamic Hook definition requires runtimeSource: ${input.id}`)
        if (!owner.contributions.dynamicHookPoints?.some(point => extensionHookSelectorMatches(point.selector, input.id))) {
          throw new Error(`Hook definition is not declared for this module: ${input.id}`)
        }
        registration = 'dynamic'
      }
      assertHookGrant(owner.grant.define, input.id, 'hooks.define')
      const key = contractKey(owner.target, input.id)
      if (contracts.has(key)) throw new Error(`Hook contract already registered: ${input.id}`)
      const contract: ExtensionHookContract = {
        ...structuredClone(input),
        runtime: 'client',
        source: {
          kind: 'extension',
          packageId: owner.packageId,
          moduleId: owner.moduleId,
          target: structuredClone(owner.target),
          registration,
          ...(options?.runtimeSource ? { runtimeSource: structuredClone(options.runtimeSource) } : {}),
        },
      }
      const limit = hookHandlerLimit(contract)
      const existingHandlers = [...handlers.values()].filter(handler =>
        targetKey(handler.owner.target) === targetKey(owner.target)
        && handler.hookId === contract.id
        && handler.hookVersion === contract.version).length
      if (existingHandlers > limit) {
        throw new Error(`Hook contract has more registered handlers than allowed (${limit}): ${contract.id}`)
      }
      const registered = { owner, contract }
      contracts.set(key, registered)
      return {
        dispose: () => {
          if (contracts.get(key) === registered) contracts.delete(key)
        },
      }
    },
    register: (owner, input) => {
      assertOwnerActive(owner)
      assertExtensionHookId(input.hookId, 'Hook handler hookId')
      if (!Number.isInteger(input.version) || input.version < 1) throw new Error(`Hook handler version must be a positive integer: ${input.hookId}`)
      if (typeof input.key !== 'string' || !extensionStorageTokenPattern.test(input.key)) throw new Error(`Hook handler key is invalid: ${input.key}`)
      const declared = owner.contributions.hookHandlers?.find(handler =>
        handler.hookId === input.hookId && handler.version === input.version && handler.key === input.key)
      const dynamic = owner.contributions.dynamicHookHandlers?.some(handler =>
        extensionHookSelectorMatches(handler.selector, input.hookId)) === true
      if (!declared && !dynamic) throw new Error(`Hook handler is not declared for this module: ${input.hookId}`)
      if (declared?.suggestedOrder !== undefined && input.suggestedOrder !== undefined && declared.suggestedOrder !== input.suggestedOrder) {
        throw new Error(`Hook handler suggestedOrder does not match manifest: ${input.hookId}`)
      }
      assertHookGrant(owner.grant.handle, input.hookId, 'hooks.handle')
      const key = handlerKey(owner, input.hookId, input.version, input.key)
      if (handlers.has(key)) throw new Error(`Hook handler already registered: ${input.hookId}/${input.key}`)
      const contract = contracts.get(contractKey(owner.target, input.hookId))?.contract
      if (contract?.version === input.version) {
        const limit = hookHandlerLimit(contract)
        const existingHandlers = [...handlers.values()].filter(handler =>
          targetKey(handler.owner.target) === targetKey(owner.target)
          && handler.hookId === contract.id
          && handler.hookVersion === contract.version).length
        if (existingHandlers >= limit) throw new Error(`Hook handler limit reached (${limit}): ${contract.id}`)
      }
      const registered: RegisteredHandler = {
        owner,
        hookId: input.hookId,
        hookVersion: input.version,
        key: input.key,
        handler: input.handler,
        suggestedOrder: input.suggestedOrder ?? declared?.suggestedOrder,
        metadata: input.metadata ? structuredClone(input.metadata) : undefined,
      }
      handlers.set(key, registered)
      return {
        dispose: () => {
          if (handlers.get(key) === registered) handlers.delete(key)
        },
      }
    },
    invoke: async (owner, input, options = {}) => {
      assertOwnerActive(owner)
      const invocationId = createId('hookcall')
      const startedAt = performance.now()
      const baseSignal = options.signal ?? owner.signal
      const caller = options.caller ?? { kind: 'host' as const, runtime: 'client' as const, source: 'studio-client' }
      const contract = contracts.get(contractKey(owner.target, input.hookId))?.contract
      if (!contract || contract.version !== input.version) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.not_found',
          message: `Hook contract not found: ${input.hookId}@${input.version}`,
        })
      }
      if (!canInvoke(owner, contract, caller)) {
        return {
          status: 'denied',
          reason: `Not authorized to invoke Hook: ${contract.id}`,
          invocationId,
          runtime: 'client',
          hookId: contract.id,
          hookVersion: contract.version,
          durationMs: elapsed(startedAt),
          handlers: [],
        }
      }
      const payloadIssues = validateJsonSchemaSubset(input.payload, contract.inputSchema, { path: 'payload' })
      if (payloadIssues.length > 0) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.invalid_payload',
          message: `Hook payload failed schema validation: ${contract.id}`,
          details: payloadIssues,
        })
      }
      if (contract.maxPayloadBytes !== undefined && utf8Bytes(input.payload) > contract.maxPayloadBytes) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.payload_too_large',
          message: `Hook payload exceeds ${contract.maxPayloadBytes} bytes: ${contract.id}`,
        })
      }
      if (baseSignal.aborted) {
        return failure(invocationId, input, startedAt, { code: 'hook.aborted', message: 'Hook invocation was aborted' })
      }
      const activeHandlers = [...handlers.values()]
        .filter(handler => handler.owner.target.kind === owner.target.kind
          && targetKey(handler.owner.target) === targetKey(owner.target)
          && handler.hookId === contract.id
          && handler.hookVersion === contract.version
          && isHandlerAuthorizedForContract(handler, contract))
        .sort(compareHandlers)
      if (activeHandlers.length === 0) {
        return {
          status: 'no_handler',
          invocationId,
          runtime: 'client',
          hookId: contract.id,
          hookVersion: contract.version,
          durationMs: elapsed(startedAt),
          handlers: [],
        }
      }
      return await runClientHandlerChain({
        contract,
        handlers: activeHandlers,
        invocationId,
        caller,
        payload: input.payload,
        signal: baseSignal,
        startedAt,
      })
    },
    dispatchHost: async (input, options) => {
      const invocationId = createId('hookcall')
      const startedAt = performance.now()
      const contract = hostContracts.get(input.hookId)
      if (!contract || contract.version !== input.version) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.not_found',
          message: `Host Hook contract not found: ${input.hookId}@${input.version}`,
        })
      }
      const payloadIssues = validateJsonSchemaSubset(input.payload, contract.inputSchema, { path: 'payload' })
      if (payloadIssues.length > 0) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.invalid_payload',
          message: `Host Hook payload failed schema validation: ${contract.id}`,
          details: payloadIssues,
        })
      }
      const signal = options.signal ?? new AbortController().signal
      if (contract.maxPayloadBytes !== undefined && utf8Bytes(input.payload) > contract.maxPayloadBytes) {
        return failure(invocationId, input, startedAt, {
          code: 'hook.payload_too_large',
          message: `Hook payload exceeds ${contract.maxPayloadBytes} bytes: ${contract.id}`,
        })
      }
      if (signal.aborted) {
        return failure(invocationId, input, startedAt, { code: 'hook.aborted', message: 'Host Hook invocation was aborted' })
      }
      const activeHandlers = [...handlers.values()]
        .filter(handler => targetKey(handler.owner.target) === targetKey(options.target)
          && handler.hookId === contract.id
          && handler.hookVersion === contract.version)
        .sort(compareHandlers)
      if (activeHandlers.length === 0) {
        return {
          status: 'no_handler',
          invocationId,
          runtime: 'client',
          hookId: contract.id,
          hookVersion: contract.version,
          durationMs: elapsed(startedAt),
          handlers: [],
        }
      }
      const caller: ExtensionHookCaller = { kind: 'host', runtime: 'client', source: 'studio-client' }
      return await runClientHandlerChain({
        contract,
        handlers: activeHandlers,
        invocationId,
        caller,
        payload: input.payload,
        signal,
        startedAt,
        ...(options.allowAbortedOwner ? { allowAbortedOwner: true } : {}),
      })
    },
    list: async (owner, input = {}) => {
      assertOwnerActive(owner)
      const hostEntries: ExtensionHookDescriptor[] = [...hostContracts.values()]
        .filter(contract => contract.visibility === 'public' || contract.source.kind === 'host')
        .filter(contract => input.hookId === undefined || contract.id === input.hookId)
        .map(contract => ({
          contract: structuredClone(contract),
          handlers: input.includeHandlers
            ? [...handlers.values()]
              .filter(handler => targetKey(handler.owner.target) === targetKey(owner.target)
                && handler.hookId === contract.id
                && handler.hookVersion === contract.version)
              .sort(compareHandlers)
              .map(handler => toHandlerDescriptor(handler, contract))
            : [],
          available: true,
        }))
      const extensionEntries: ExtensionHookDescriptor[] = [...contracts.values()]
        .filter(entry => targetKey(entry.owner.target) === targetKey(owner.target))
        .filter(entry => isContractVisible(owner, entry.contract))
        .filter(entry => input.hookId === undefined || entry.contract.id === input.hookId)
        .map(entry => ({
          contract: structuredClone(entry.contract),
          handlers: input.includeHandlers
            ? [...handlers.values()]
              .filter(handler => handler.owner.target.kind === entry.owner.target.kind
                && targetKey(handler.owner.target) === targetKey(entry.owner.target)
                && handler.hookId === entry.contract.id
                && handler.hookVersion === entry.contract.version)
              .sort(compareHandlers)
              .map(handler => toHandlerDescriptor(handler, entry.contract))
            : [],
          available: true,
        }))
      return [...hostEntries, ...extensionEntries]
    },
  }
}

async function runClientHandlerChain(input: {
  contract: ExtensionHookContract
  handlers: readonly RegisteredHandler[]
  invocationId: string
  caller: ExtensionHookCaller
  payload: JsonValue
  signal: AbortSignal
  startedAt: number
  allowAbortedOwner?: boolean
}): Promise<ExtensionHookInvocationResult> {
  const handlersLimit = hookHandlerLimit(input.contract)
  if (input.handlers.length > handlersLimit) {
    return clientChainedFailure(input, [], {
      code: 'hook.duplicate_handler',
      message: `Hook contract allows at most ${handlersLimit} active handlers: ${input.contract.id}`,
    })
  }
  const execute = async (handler: RegisteredHandler, payload: JsonValue): Promise<HandlerExecution> => executeHandler({
    handler,
    contract: input.contract,
    invocationId: input.invocationId,
    caller: input.caller,
    payload,
    signal: input.signal,
    ...(input.allowAbortedOwner ? { allowAbortedOwner: true } : {}),
  })
  const base = {
    invocationId: input.invocationId,
    runtime: 'client' as const,
    hookId: input.contract.id,
    hookVersion: input.contract.version,
  }
  const outcomes: ExtensionHookHandlerOutcome[] = []
  if (input.contract.mode === 'observe') {
    const executions = input.contract.observationMode === 'parallel'
      ? await Promise.all(input.handlers.map(handler => execute(handler, input.payload)))
      : await sequentialClientExecutions(input.handlers, handler => execute(handler, input.payload))
    outcomes.push(...executions.map(execution => execution.outcome))
    return { ...base, status: 'completed', durationMs: elapsed(input.startedAt), handlers: outcomes }
  }
  if (input.contract.mode === 'transform') {
    let current = input.payload
    for (const handler of input.handlers) {
      const execution = await execute(handler, current)
      outcomes.push(execution.outcome)
      if (input.signal.aborted) return clientChainedFailure(input, outcomes, { code: 'hook.aborted', message: 'Hook invocation was aborted' })
      if (execution.outcome.status !== 'completed' || execution.value === undefined) {
        if (input.contract.errorPolicy === 'fail-open') {
          return {
            ...base,
            status: 'fallback',
            ...(execution.outcome.error ? { reason: execution.outcome.error.message } : {}),
            durationMs: elapsed(input.startedAt),
            handlers: outcomes,
          }
        }
        return clientChainedFailure(input, outcomes, execution.outcome.error ?? {
          code: 'hook.invalid_result', message: `Transform Hook Handler returned no value: ${execution.outcome.handlerKey}`,
        })
      }
      current = execution.value
    }
    return { ...base, status: 'completed', value: current, durationMs: elapsed(input.startedAt), handlers: outcomes }
  }
  if (input.contract.mode === 'guard') {
    for (const handler of input.handlers) {
      const execution = await execute(handler, input.payload)
      outcomes.push(execution.outcome)
      if (input.signal.aborted) return clientChainedFailure(input, outcomes, { code: 'hook.aborted', message: 'Hook invocation was aborted' })
      if (execution.outcome.status !== 'completed') {
        if (input.contract.errorPolicy === 'fail-open') continue
        return clientChainedFailure(input, outcomes, execution.outcome.error ?? {
          code: 'hook.handler_failed', message: `Guard Hook Handler failed: ${execution.outcome.handlerKey}`,
        })
      }
      if (!execution.decision) {
        return clientChainedFailure(input, outcomes, { code: 'hook.invalid_result', message: 'Guard Hook Handler returned no decision' })
      }
      if (execution.decision.decision === 'deny') {
        outcomes[outcomes.length - 1] = {
          ...execution.outcome,
          status: 'denied',
          ...(execution.decision.reason === undefined ? {} : { reason: execution.decision.reason }),
        }
        return {
          ...base,
          status: 'denied',
          ...(execution.decision.reason === undefined ? {} : { reason: execution.decision.reason }),
          durationMs: elapsed(input.startedAt),
          handlers: outcomes,
        }
      }
    }
    return { ...base, status: 'completed', durationMs: elapsed(input.startedAt), handlers: outcomes }
  }
  const execution = await execute(input.handlers[0]!, input.payload)
  outcomes.push(execution.outcome)
  if (input.signal.aborted) return clientChainedFailure(input, outcomes, { code: 'hook.aborted', message: 'Hook invocation was aborted' })
  if (execution.outcome.status !== 'completed' || execution.value === undefined) {
    return clientChainedFailure(input, outcomes, execution.outcome.error ?? {
      code: 'hook.invalid_result', message: `Action Hook Handler returned no value: ${execution.outcome.handlerKey}`,
    })
  }
  return { ...base, status: 'completed', value: execution.value, durationMs: elapsed(input.startedAt), handlers: outcomes }
}

function clientChainedFailure(
  input: Pick<Parameters<typeof runClientHandlerChain>[0], 'invocationId' | 'contract' | 'startedAt'>,
  handlers: readonly ExtensionHookHandlerOutcome[],
  error: ExtensionHookError,
): ExtensionHookInvocationResult {
  return {
    status: 'failed',
    invocationId: input.invocationId,
    runtime: 'client',
    hookId: input.contract.id,
    hookVersion: input.contract.version,
    durationMs: elapsed(input.startedAt),
    handlers: [...handlers],
    error,
  }
}

function hookHandlerLimit(contract: ExtensionHookContract): number {
  if (contract.mode === 'action') return 1
  return contract.maxHandlers ?? 1_000
}

async function sequentialClientExecutions<T>(
  values: readonly T[],
  execute: (value: T) => Promise<HandlerExecution>,
): Promise<HandlerExecution[]> {
  const results: HandlerExecution[] = []
  for (const value of values) results.push(await execute(value))
  return results
}

async function executeHandler(input: {
  handler: RegisteredHandler
  contract: ExtensionHookContract
  invocationId: string
  caller: ExtensionHookCaller
  payload: JsonValue
  signal: AbortSignal
  allowAbortedOwner?: boolean
}): Promise<HandlerExecution> {
  const startedAt = performance.now()
  const signal = input.allowAbortedOwner ? input.signal : AbortSignal.any([input.signal, input.handler.owner.signal])
  const base = {
    handlerKey: input.handler.key,
    packageId: input.handler.owner.packageId,
    moduleId: input.handler.owner.moduleId,
    instanceId: input.handler.owner.instanceId,
    runtime: 'client' as const,
  }
  if (signal.aborted) return { outcome: { ...base, status: 'skipped', reason: 'aborted', durationMs: elapsed(startedAt) } }
  const context: ExtensionHookHandlerContext = {
    hookId: input.contract.id,
    hookVersion: input.contract.version,
    hookRuntime: 'client',
    mode: input.contract.mode,
    invocationId: input.invocationId,
    caller: input.caller,
    handler: {
      packageId: input.handler.owner.packageId,
      moduleId: input.handler.owner.moduleId,
      instanceId: input.handler.owner.instanceId,
      runtime: 'client',
      target: structuredClone(input.handler.owner.target),
      key: input.handler.key,
    },
    signal,
    logger: input.handler.owner.logger,
    diagnostics: { report: input.handler.owner.reportDiagnostic },
    ...(input.handler.metadata ? { metadata: structuredClone(input.handler.metadata) } : {}),
  }
  try {
    const result = await input.handler.handler(structuredClone(input.payload), context)
    signal.throwIfAborted()
    const outcome: ExtensionHookHandlerOutcome = { ...base, status: 'completed', durationMs: elapsed(startedAt) }
    if (input.contract.mode === 'observe') {
      if (result !== undefined) throw invalidClientHookResult('Observe Hook handlers must return undefined')
      return { outcome }
    }
    if (input.contract.mode === 'guard') {
      return { outcome, decision: readClientGuardDecision(result) }
    }
    const value = cloneClientHookJsonValue(result)
    assertClientHookResultSize(input.contract, value)
    const issues = validateJsonSchemaSubset(value, input.contract.resultSchema, { path: 'result' })
    if (issues.length > 0) throw invalidClientHookResult(`Hook result failed schema validation: ${input.contract.id}`, issues)
    return { outcome, value }
  } catch (error) {
    const failure = hookFailure(error)
    input.handler.owner.logger.warn('Hook handler failed', {
      event: 'hook.handler_failed',
      data: {
        hookId: input.contract.id,
        hookVersion: input.contract.version,
        handlerKey: input.handler.key,
        error: failure.message,
      },
    })
    input.handler.owner.reportDiagnostic({
      severity: 'error',
      code: failure.code,
      message: failure.message,
      source: 'extension-hook',
      details: { hookId: input.contract.id, hookVersion: input.contract.version, handlerKey: input.handler.key },
    })
    return { outcome: { ...base, status: 'failed', durationMs: elapsed(startedAt), error: failure } }
  }
}

function invalidClientHookResult(message: string, details?: JsonValue): Error & { code: 'hook.invalid_result' } {
  return Object.assign(new Error(message), { code: 'hook.invalid_result' as const, ...(details === undefined ? {} : { details }) })
}

function cloneClientHookJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidClientHookResult('Hook result must be finite JSON')
    return value
  }
  if (Array.isArray(value)) return value.map(item => cloneClientHookJsonValue(item))
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw invalidClientHookResult('Hook result must be a JSON object')
    const output: Record<string, JsonValue> = {}
    for (const [key, item] of Object.entries(value)) output[key] = cloneClientHookJsonValue(item)
    return output
  }
  throw invalidClientHookResult('Hook result must be JSON-compatible')
}

function readClientGuardDecision(value: unknown): ExtensionGuardHookDecision {
  if (!isRecord(value)) throw invalidClientHookResult('Guard Hook handlers must return a decision object')
  if (value.decision === 'allow') return { decision: 'allow' }
  if (value.decision !== 'deny') throw invalidClientHookResult('Guard Hook decision must be allow or deny')
  if (value.reason !== undefined && (typeof value.reason !== 'string' || value.reason.length > 1_024)) {
    throw invalidClientHookResult('Guard Hook deny reason is invalid')
  }
  const details = value.details === undefined ? undefined : cloneClientHookJsonValue(value.details)
  return {
    decision: 'deny',
    ...(value.reason === undefined ? {} : { reason: value.reason }),
    ...(details === undefined ? {} : { details }),
  }
}

function assertClientHookResultSize(contract: ExtensionHookContract, value: JsonValue): void {
  if (contract.maxResultBytes === undefined) return
  if (utf8Bytes(value) > contract.maxResultBytes) {
    throw Object.assign(new Error(`Hook result exceeds ${contract.maxResultBytes} bytes: ${contract.id}`), { code: 'hook.result_too_large' })
  }
}

function utf8Bytes(value: JsonValue): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

function assertOwnerActive(owner: ClientHookOwner): void {
  owner.signal.throwIfAborted()
}

function assertRuntimeDefinition(owner: ClientHookOwner, definition: ExtensionHookDefinition): void {
  const hookId = definition.id
  assertExtensionHookId(definition.id, 'Hook id')
  if (!definition.id.startsWith(`${owner.packageId}.`)) throw new Error(`Hook must use package namespace: ${definition.id}`)
  if (definition.id.startsWith('loom.')) throw new Error(`Hook cannot use the reserved host namespace: ${definition.id}`)
  if (!Number.isInteger(definition.version) || definition.version < 1) throw new Error(`Hook version must be a positive integer: ${definition.id}`)
  if (!isSupportedExtensionHookMode(definition.mode)) throw new Error(`Unsupported Hook mode: ${hookId}`)
  if (!isRecord(definition.inputSchema)) throw new Error(`Hook inputSchema must be an object: ${hookId}`)
  if (typeof definition.title !== 'string' || !definition.title.trim() || definition.title.length > 255) throw new Error(`Hook title is invalid: ${hookId}`)
  if (definition.visibility !== 'public' && definition.visibility !== 'protected') throw new Error(`Hook visibility is invalid: ${hookId}`)
  if (definition.invocableBy !== 'owner' && definition.invocableBy !== 'public') throw new Error(`Extension Hook must be owner or public invocable: ${hookId}`)
  if (definition.mode === 'observe') {
    if (definition.observationMode !== 'sequential' && definition.observationMode !== 'parallel') {
      throw new Error(`Hook observationMode is invalid: ${hookId}`)
    }
    if ('resultSchema' in definition || 'errorPolicy' in definition) throw new Error(`Observe Hook cannot define resultSchema or errorPolicy: ${hookId}`)
    return
  }
  if ('observationMode' in definition) throw new Error(`Hook observationMode is only valid for observe mode: ${hookId}`)
  if (definition.mode === 'guard') {
    if ('resultSchema' in definition) throw new Error(`Guard Hook cannot define resultSchema: ${hookId}`)
  } else if (!isRecord(definition.resultSchema)) {
    throw new Error(`Hook resultSchema must be an object: ${hookId}`)
  }
  if (definition.errorPolicy !== 'fail-open' && definition.errorPolicy !== 'fail-closed') {
    throw new Error(`Hook errorPolicy is invalid: ${hookId}`)
  }
  if (definition.mode === 'action') {
    if (definition.errorPolicy !== 'fail-closed') throw new Error(`Action Hook must use fail-closed errorPolicy: ${hookId}`)
    if (definition.maxHandlers !== undefined && definition.maxHandlers !== 1) throw new Error(`Action Hook maxHandlers must be 1: ${hookId}`)
  }
}

function assertHookGrant(selectors: readonly string[], hookId: string, capability: string): void {
  if (!selectors.some(selector => extensionHookSelectorMatches(selector, hookId))) {
    throw new Error(`Extension is not granted ${capability} for Hook: ${hookId}`)
  }
}

function canInvoke(owner: ClientHookOwner, contract: ExtensionHookContract, caller: ExtensionHookCaller): boolean {
  if (caller.kind === 'host' || caller.kind === 'agent') return true
  if (contract.invocableBy === 'host-only') return false
  if (contract.source.kind === 'extension'
    && caller.packageId === contract.source.packageId
    && caller.moduleId === contract.source.moduleId) return true
  return contract.invocableBy === 'public'
    && owner.grant.invoke.some(selector => extensionHookSelectorMatches(selector, contract.id))
}

function isHandlerAuthorizedForContract(handler: RegisteredHandler, contract: ExtensionHookContract): boolean {
  if (contract.visibility === 'public') return true
  if (contract.source.kind === 'extension' && handler.owner.packageId === contract.source.packageId) return true
  return handler.owner.grant.handle.includes(contract.id)
}

function isContractVisible(owner: ClientHookOwner, contract: ExtensionHookContract): boolean {
  if (contract.visibility === 'public') return true
  return contract.source.kind === 'extension' && contract.source.packageId === owner.packageId
}

function toHandlerDescriptor(handler: RegisteredHandler, contract: ExtensionHookContract): ExtensionHookHandlerDescriptor {
  const authorized = isHandlerAuthorizedForContract(handler, contract)
  return {
    hookId: handler.hookId,
    hookVersion: handler.hookVersion,
    key: handler.key,
    packageId: handler.owner.packageId,
    moduleId: handler.owner.moduleId,
    instanceId: handler.owner.instanceId,
    runtime: 'client',
    target: structuredClone(handler.owner.target),
    registration: handler.owner.contributions.hookHandlers?.some(item =>
      item.hookId === handler.hookId && item.version === handler.hookVersion && item.key === handler.key) ? 'declared' : 'dynamic',
    ...(handler.suggestedOrder !== undefined ? { suggestedOrder: handler.suggestedOrder } : {}),
    ...(handler.metadata ? { metadata: structuredClone(handler.metadata) } : {}),
    state: authorized ? 'active' : 'degraded',
    ...(authorized ? {} : { unavailableReason: 'Protected Hook requires an exact handle selector' }),
  }
}

function compareHandlers(left: RegisteredHandler, right: RegisteredHandler): number {
  const order = (left.suggestedOrder ?? 0) - (right.suggestedOrder ?? 0)
  if (order !== 0) return order
  return `${left.owner.packageId}/${left.owner.moduleId}/${left.key}`
    .localeCompare(`${right.owner.packageId}/${right.owner.moduleId}/${right.key}`)
}



function contractKey(target: ExtensionInstallationTarget, hookId: string): string {
  return JSON.stringify([targetKey(target), hookId])
}

function handlerKey(owner: ClientHookOwner, hookId: string, version: number, key: string): string {
  return JSON.stringify([targetKey(owner.target), hookId, version, owner.packageId, owner.moduleId, owner.instanceId, key])
}

function targetKey(target: ExtensionInstallationTarget): string {
  return target.kind === 'global' ? 'global' : `card:${target.cardId}`
}

function elapsed(startedAt: number): number {
  return Number((performance.now() - startedAt).toFixed(2))
}

function failure(
  invocationId: string,
  input: ExtensionHookInvokeInput,
  startedAt: number,
  error: { code: ExtensionHookErrorCode; message: string; details?: JsonValue },
): ExtensionHookInvocationResult {
  return {
    status: 'failed',
    invocationId,
    runtime: 'client',
    hookId: input.hookId,
    hookVersion: input.version,
    durationMs: elapsed(startedAt),
    handlers: [],
    error: { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) },
  }
}

function hookFailure(error: unknown): { code: ExtensionHookErrorCode; message: string } {
  if (error instanceof Error && error.name === 'AbortError') return { code: 'hook.aborted', message: error.message || 'Hook invocation was aborted' }
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    && [
      'hook.not_found', 'hook.version_mismatch', 'hook.unauthorized', 'hook.unsupported_mode', 'hook.unsupported_runtime',
      'hook.no_handler', 'hook.duplicate_handler', 'hook.invalid_definition', 'hook.invalid_payload', 'hook.invalid_result',
      'hook.payload_too_large', 'hook.result_too_large', 'hook.aborted', 'hook.timed_out', 'hook.handler_failed',
    ].includes(error.code)
    ? error.code as ExtensionHookErrorCode
    : 'hook.handler_failed'
  return { code, message: error instanceof Error ? error.message : String(error) }
}

function jsonEquals(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => jsonEquals(item, right[index]))
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left).sort()
    const rightKeys = Object.keys(right).sort()
    if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) return false
    return leftKeys.every(key => jsonEquals((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
  }
  return false
}
