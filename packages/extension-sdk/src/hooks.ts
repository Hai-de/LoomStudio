import type { ExtensionLogWriter } from '@loom-studio/logging'
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type { ExtensionInstallationTarget } from './installation.js'
import type { ExtensionRegistrationHandle } from './registration.js'

export type ExtensionRuntime = 'server' | 'client' | 'client-worker'
export type ExtensionHookRuntime = ExtensionRuntime

/** Hook payloads and future transform/action results must remain JSON values. */
export type ExtensionHookJson = JsonValue

/** Uses the same JSON Schema subset as Agent Tool input validation. */
export type ExtensionHookJsonSchema = JsonObject

/**
 * Exact Hook ID, a trailing namespace wildcard such as `loom.prompt.*`,
 * or `*` for all public Hooks. Protected Hooks require an exact selector.
 */
export type ExtensionHookSelector = string

export type ExtensionHookErrorCode =
  | 'hook.not_found'
  | 'hook.version_mismatch'
  | 'hook.unauthorized'
  | 'hook.unsupported_mode'
  | 'hook.unsupported_runtime'
  | 'hook.no_handler'
  | 'hook.duplicate_handler'
  | 'hook.invalid_definition'
  | 'hook.invalid_payload'
  | 'hook.invalid_result'
  | 'hook.payload_too_large'
  | 'hook.result_too_large'
  | 'hook.aborted'
  | 'hook.timed_out'
  | 'hook.handler_failed'

export type ExtensionHookError = {
  code: ExtensionHookErrorCode
  message: string
  details?: JsonValue
}

export const extensionHookModes = ['observe', 'transform', 'guard', 'action'] as const
export type ExtensionHookMode = (typeof extensionHookModes)[number]

export const supportedExtensionHookModes = extensionHookModes
export type SupportedExtensionHookMode = (typeof supportedExtensionHookModes)[number]

export function isSupportedExtensionHookMode(mode: ExtensionHookMode): mode is SupportedExtensionHookMode {
  return (supportedExtensionHookModes as readonly ExtensionHookMode[]).includes(mode)
}

export type ExtensionHookVisibility = 'public' | 'protected'
export type ExtensionHookInvocability = 'host-only' | 'owner' | 'public'
export type ExtensionHookStability = 'experimental' | 'stable' | 'deprecated'
export type ExtensionHookErrorPolicy = 'fail-open' | 'fail-closed'
export type ExtensionHookRegistrationOrigin = 'declared' | 'dynamic'
export type ExtensionHookRegistrationMode = 'declared' | 'dynamic'

export type ExtensionHookDefinitionBase = {
  id: string
  version: number
  title: string
  description?: string
  stability: ExtensionHookStability
  /** Public Hooks may be selected by a trailing wildcard; protected Hooks require an exact selector. */
  visibility: ExtensionHookVisibility
  /** Host Hooks are host-only by default; Extension Hooks default to owner invocation. */
  invocableBy: ExtensionHookInvocability
  /** Validated against the shared Agent Tool JSON Schema subset. */
  inputSchema: ExtensionHookJsonSchema
  maxHandlers?: number
  /** Host resolves and clamps payload/result budgets per runtime. */
  maxPayloadBytes?: number
  maxResultBytes?: number
}

export type ExtensionObserveHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'observe'
  observationMode: 'sequential' | 'parallel'
  resultSchema?: never
  errorPolicy?: never
}

export type ExtensionTransformHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'transform'
  /** Every transform Handler output must validate against this schema. */
  resultSchema: ExtensionHookJsonSchema
  /** fail-open returns a fallback result; fail-closed aborts the invocation. */
  errorPolicy: ExtensionHookErrorPolicy
  observationMode?: never
}

export type ExtensionGuardHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'guard'
  /** Guard handlers return the fixed allow/deny decision shape, not a transformed payload. */
  resultSchema?: never
  /** fail-open allows on Handler failure; fail-closed aborts the invocation. */
  errorPolicy: ExtensionHookErrorPolicy
  observationMode?: never
}

export type ExtensionActionHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'action'
  /** The single action Handler result must validate against this schema. */
  resultSchema: ExtensionHookJsonSchema
  errorPolicy: 'fail-closed'
  maxHandlers?: 1
  observationMode?: never
}

export type ExtensionHookDefinition =
  | ExtensionObserveHookDefinition
  | ExtensionTransformHookDefinition
  | ExtensionGuardHookDefinition
  | ExtensionActionHookDefinition

export type ExtensionHookRuntimeSource = {
  /** Host-visible source identity, for example a user-script Record ID. */
  id: string
  /** Source revision/hash used for dynamic contract versioning and audits. */
  version?: string
  label?: string
}

export type ExtensionHookSource =
  | { kind: 'host'; id: string }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      target?: ExtensionInstallationTarget
      registration: ExtensionHookRegistrationOrigin
      runtimeSource?: ExtensionHookRuntimeSource
    }

export type ExtensionHookContract = ExtensionHookDefinition & {
  runtime: ExtensionHookRuntime
  source: ExtensionHookSource
}

export type ExtensionHookCaller =
  | { kind: 'host'; runtime: ExtensionRuntime; source: string }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      instanceId: string
      target?: ExtensionInstallationTarget
    }
  | {
      kind: 'agent'
      runId?: string
      toolInvocationId?: string
    }

export type ExtensionHookHandlerIdentity = {
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  target?: ExtensionInstallationTarget
  /** Stable and unique within the Module/installation target. */
  key: string
}

export type ExtensionHookDiagnosticInput = {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
  details?: JsonValue
  source?: string
}

export type ExtensionHookHandlerContext = Readonly<{
  hookId: string
  hookVersion: number
  hookRuntime: ExtensionHookRuntime
  mode: ExtensionHookMode
  invocationId: string
  caller: ExtensionHookCaller
  handler: ExtensionHookHandlerIdentity
  signal: AbortSignal
  logger: ExtensionLogWriter
  diagnostics: {
    report(input: ExtensionHookDiagnosticInput): void
  }
  /** Registration audit data only; the Host does not interpret it. */
  metadata?: Readonly<JsonObject>
}>

export type ExtensionObserveHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => void | Promise<void>

export type ExtensionTransformHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionHookJson | Promise<ExtensionHookJson>

export type ExtensionGuardHookDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason?: string; details?: ExtensionHookJson }

export type ExtensionGuardHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionGuardHookDecision | Promise<ExtensionGuardHookDecision>

export type ExtensionActionHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionHookJson | Promise<ExtensionHookJson>

export type ExtensionHookHandler =
  | ExtensionObserveHookHandler
  | ExtensionTransformHookHandler
  | ExtensionGuardHookHandler
  | ExtensionActionHookHandler

export type ExtensionHookRegistrationInput = {
  hookId: string
  version: number
  /** Stable and unique within the Module; dynamic scripts should use `script:<recordId>`. */
  key: string
  handler: ExtensionHookHandler
  suggestedOrder?: number
  /** Discovery/audit metadata only, limited by the Host and never used for authorization. */
  metadata?: JsonObject
}

export type ExtensionHookHandlerDescriptor = {
  hookId: string
  hookVersion: number
  key: string
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  target?: ExtensionInstallationTarget
  registration: ExtensionHookRegistrationMode
  suggestedOrder?: number
  metadata?: JsonObject
  state: 'dormant' | 'active' | 'degraded'
  unavailableReason?: string
}

export type ExtensionHookDefineOptions = {
  /** Dynamic contracts must provide source identity so discovery and lifecycle release remain auditable. */
  runtimeSource?: ExtensionHookRuntimeSource
}

export type ExtensionHookListInput = {
  runtime?: ExtensionHookRuntime
  hookId?: string
  includeHandlers?: boolean
}

export type ExtensionHookDescriptor = {
  contract: ExtensionHookContract
  handlers: readonly ExtensionHookHandlerDescriptor[]
  available: boolean
  unavailableReason?: string
}

export type ExtensionHookInvokeInput = {
  hookId: string
  version: number
  payload: ExtensionHookJson
}

export type ExtensionHookHandlerOutcome = {
  handlerKey: string
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  status: 'completed' | 'skipped' | 'failed' | 'timed_out' | 'denied'
  durationMs?: number
  error?: ExtensionHookError
  reason?: string
}

type ExtensionHookInvocationResultBase = {
  invocationId: string
  runtime: ExtensionHookRuntime
  hookId: string
  hookVersion: number
  durationMs: number
  handlers: readonly ExtensionHookHandlerOutcome[]
}

export type ExtensionHookInvocationResult<TResult extends JsonValue = JsonValue> =
  | (ExtensionHookInvocationResultBase & { status: 'completed'; value?: TResult })
  | (ExtensionHookInvocationResultBase & { status: 'fallback'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'skipped'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'denied'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'no_handler' })
  | (ExtensionHookInvocationResultBase & { status: 'failed'; error: ExtensionHookError })
  | (ExtensionHookInvocationResultBase & { status: 'timed_out'; timeoutMs?: number })

export type ExtensionHookHostApi = {
  /** Static definitions reconcile with Manifest hookPoints; dynamic definitions reconcile with dynamicHookPoints. */
  define(
    input: ExtensionHookDefinition,
    options?: ExtensionHookDefineOptions,
  ): ExtensionRegistrationHandle
  register(input: ExtensionHookRegistrationInput): ExtensionRegistrationHandle
  invoke<TResult extends JsonValue = JsonValue>(
    input: ExtensionHookInvokeInput,
  ): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: ExtensionHookListInput): Promise<readonly ExtensionHookDescriptor[]>
}

/** Worker Hook registration is remote through the Worker MessagePort bridge, so all methods are async. */
export type WorkerExtensionHookHostApi = {
  define(
    input: ExtensionHookDefinition,
    options?: ExtensionHookDefineOptions,
  ): Promise<ExtensionRegistrationHandle>
  register(input: ExtensionHookRegistrationInput): Promise<ExtensionRegistrationHandle>
  invoke<TResult extends JsonValue = JsonValue>(
    input: ExtensionHookInvokeInput,
  ): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: ExtensionHookListInput): Promise<readonly ExtensionHookDescriptor[]>
}

/**
 * Host-internal V1 policy. Detached observe invocations never delay a Client
 * lifecycle; handlerTimeoutMs is for diagnostics and cleanup only and is not
 * author-configurable through the public API.
 */
export type ExtensionClientObserveSchedulingPolicy = {
  dispatch: 'detached'
  hostWaitBudgetMs: 0
  handlerTimeoutMs?: number
}

export type ExtensionHookCapabilityRequest = {
  'hooks.handle'?: readonly ExtensionHookSelector[]
  'hooks.invoke'?: readonly ExtensionHookSelector[]
  'hooks.define'?: readonly ExtensionHookSelector[]
}

export type ExtensionHookCapabilityGrant = {
  handle: readonly ExtensionHookSelector[]
  invoke: readonly ExtensionHookSelector[]
  define: readonly ExtensionHookSelector[]
}

export type ExtensionHookPointContribution = ExtensionHookDefinition

export type ExtensionHookHandlerContribution = {
  hookId: string
  version: number
  key: string
  suggestedOrder?: number
  metadata?: JsonObject
}

export type ExtensionDynamicHookHandlerContribution = {
  /** Must fall inside the Module's hooks.handle grant selector. */
  selector: ExtensionHookSelector
  reason?: string
}

export type ExtensionDynamicHookPointContribution = {
  /** Must fall inside the Module's hooks.define grant selector. */
  selector: ExtensionHookSelector
  reason?: string
}

export type ExtensionHookRuntimeContributions = {
  hookPoints?: ExtensionHookPointContribution[]
  hookHandlers?: ExtensionHookHandlerContribution[]
  dynamicHookHandlers?: ExtensionDynamicHookHandlerContribution[]
  dynamicHookPoints?: ExtensionDynamicHookPointContribution[]
}

export const extensionHookIdPattern = /^[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)+$/
export const extensionHookSelectorPattern = /^(?:\*|[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)*(?:\.\*)?)$/

export function assertExtensionHookId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !extensionHookIdPattern.test(value)) throw new Error(`${label} is invalid: ${String(value)}`)
}

export function isExtensionHookSelector(value: unknown): value is string {
  return typeof value === 'string' && extensionHookSelectorPattern.test(value)
}

export function extensionHookSelectorMatches(selector: string, hookId: string): boolean {
  if (selector === '*') return true
  if (selector.endsWith('.*')) return hookId.startsWith(selector.slice(0, -1))
  return selector === hookId
}

export function readExtensionHookSelectors(value: unknown, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 128) throw new Error(`${label} must be a bounded string array`)
  const selectors = new Set<string>()
  for (const selector of value) {
    if (!isExtensionHookSelector(selector)) throw new Error(`${label} contains an invalid selector: ${String(selector)}`)
    selectors.add(selector)
  }
  if (selectors.size !== value.length) throw new Error(`${label} must not contain duplicates`)
  return [...selectors]
}
