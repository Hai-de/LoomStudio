import { createFrameRequestClient } from '@loom-studio/extension-sdk'
import type {
  ClientExtensionLogger,
  ExtensionHookCaller,
  ExtensionHookDefineOptions,
  ExtensionHookDefinition,
  ExtensionHookHandler,
  ExtensionHookHandlerContext,
  ExtensionHookHandlerIdentity,
  ExtensionHookInvokeInput,
  ExtensionHookInvocationResult,
  ExtensionHookListInput,
  ExtensionHookMode,
  ExtensionHookRegistrationInput,
  ExtensionHookRuntime,
  ExtensionRegistrationHandle,
  JsonValue,
  WorkerExtensionActivationContext,
} from '@loom-studio/extension-sdk'
import type { JsonObject } from '@loom-studio/shared'
import { isFrameRecord } from '../iframe-runtime/frame-channel.js'

export function createWorkerContext(port: MessagePort, extension: WorkerExtensionActivationContext['extension']) {
  const client = createFrameRequestClient(port)
  const controller = new AbortController()
  const subscriptions = new Map<string, { handler(value: unknown): void | Promise<void>; onError?(error: Error): void }>()
  const hookHandlers = new Map<string, ExtensionHookHandler>()
  const hookInvocations = new Map<string, AbortController>()
  const diagnostic = (error: unknown) => {
    if (!controller.signal.aborted) port.postMessage({ type: 'loom:worker.diagnostic', message: error instanceof Error ? error.message : String(error) })
  }
  function receive(event: MessageEvent) {
    const message: unknown = event.data
    if (!isFrameRecord(message)) return
    if (message.type === 'loom:ctx.disposed') { dispose(); return }
    if (message.type === 'loom:hook.cancel') {
      if (typeof message.requestId === 'string') hookInvocations.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'loom:hook.invoke') {
      void handleHookInvocation(message)
      return
    }
    if (message.type !== 'loom:worker.subscription' || typeof message.id !== 'string' || controller.signal.aborted) return
    const subscription = subscriptions.get(message.id)
    if (!subscription) return
    void Promise.resolve().then(() => {
      if (controller.signal.aborted || subscriptions.get(message.id as string) !== subscription) return
      if (typeof message.error === 'string') {
        const error = new Error(message.error)
        if (subscription.onError) subscription.onError(error)
        else diagnostic(error)
      } else return subscription.handler(message.value)
    }).catch(diagnostic)
  }
  port.addEventListener('message', receive)
  const request = <T>(method: string, params?: unknown) => client.request(method, params) as Promise<T>
  async function subscribe<T>(method: string, params: Record<string, unknown>, handler: (value: T) => void | Promise<void>, onError?: (error: Error) => void): Promise<ExtensionRegistrationHandle> {
    const id = crypto.randomUUID()
    subscriptions.set(id, { handler: value => handler(value as T), onError })
    try { await request(method, { ...params, id }) } catch (error) {
      subscriptions.delete(id)
      // A timed-out request may have registered before its reply was lost.
      if (!controller.signal.aborted) void request('subscription.dispose', id).catch(diagnostic)
      throw error
    }
    if (controller.signal.aborted) { subscriptions.delete(id); throw new Error('Worker context disposed') }
    return { dispose: async () => {
      if (!subscriptions.delete(id)) return
      await request('subscription.dispose', id)
    } }
  }
  function logger(namespaces: string[] = []): ClientExtensionLogger {
    const log: ClientExtensionLogger['log'] = (level, message, fields) => {
      void request('logger.log', { namespaces, level, message, fields }).catch(diagnostic)
    }
    return {
      child: name => logger([...namespaces, name]), log,
      debug: (message, data) => log('debug', message, { data }),
      info: (message, data) => log('info', message, { data }),
      warn: (message, data) => log('warn', message, { data }),
      error: (message, data) => log('error', message, { data }),
    }
  }
  function postHookResult(requestId: string, ok: boolean, error?: unknown): void {
    if (controller.signal.aborted) return
    try {
      port.postMessage({ type: 'loom:hook.result', requestId, ok, ...(ok ? {} : { error: error instanceof Error ? error.message : String(error) }) })
    } catch (failure) { diagnostic(failure) }
  }

  async function handleHookInvocation(message: Record<string, unknown>): Promise<void> {
    const requestId = typeof message.requestId === 'string' ? message.requestId : ''
    if (!requestId || controller.signal.aborted) return
    const handlerKey = typeof message.handlerKey === 'string' ? message.handlerKey : ''
    const handler = hookHandlers.get(handlerKey)
    const invocation = isFrameRecord(message.invocation) ? message.invocation : undefined
    if (!handler || !invocation) {
      postHookResult(requestId, false, new Error('Worker Hook handler is not registered'))
      return
    }
    const invocationController = new AbortController()
    hookInvocations.set(requestId, invocationController)
    try {
      const invocationId = typeof invocation.invocationId === 'string' ? invocation.invocationId : requestId
      const hookId = typeof invocation.hookId === 'string' ? invocation.hookId : ''
      const hookVersion = typeof invocation.hookVersion === 'number' ? invocation.hookVersion : 0
      const hookRuntime = invocation.hookRuntime
      const mode = invocation.mode
      if (!hookId || !Number.isInteger(hookVersion) || hookVersion < 1
        || (hookRuntime !== 'server' && hookRuntime !== 'client' && hookRuntime !== 'client-worker')
        || (mode !== 'observe' && mode !== 'transform' && mode !== 'guard' && mode !== 'action')
        || !isFrameRecord(invocation.handler)
        || !isFrameRecord(invocation.caller)) {
        throw new Error('Worker Hook invocation envelope is invalid')
      }
      const signal = AbortSignal.any([controller.signal, invocationController.signal])
      const handlerContext: ExtensionHookHandlerContext = {
        hookId,
        hookVersion,
        hookRuntime: hookRuntime as ExtensionHookRuntime,
        mode: mode as ExtensionHookMode,
        invocationId,
        caller: invocation.caller as unknown as ExtensionHookCaller,
        handler: invocation.handler as unknown as ExtensionHookHandlerIdentity,
        signal,
        logger: logger(['hook']),
        diagnostics: {
          report: input => {
            if (!signal.aborted) void request('hooks.diagnostic', input).catch(diagnostic)
          },
        },
        ...(isFrameRecord(invocation.metadata) ? { metadata: invocation.metadata as Readonly<JsonObject> } : {}),
      }
      const result = await handler(message.payload as JsonValue, handlerContext)
      if (result !== undefined) throw new Error('Observe Hook handlers must return undefined')
      postHookResult(requestId, true)
    } catch (error) {
      postHookResult(requestId, false, error)
    } finally {
      if (hookInvocations.get(requestId) === invocationController) hookInvocations.delete(requestId)
    }
  }

  const context: WorkerExtensionActivationContext = {
    extension, signal: controller.signal, logger: logger(),
    hooks: {
      define: async (definition: ExtensionHookDefinition, options?: ExtensionHookDefineOptions) => {
        const id = await request<string>('hooks.define', { definition, options })
        return { dispose: async () => {
          if (controller.signal.aborted) return
          await request('hook.handle.dispose', id)
        } }
      },
      register: async (input: ExtensionHookRegistrationInput) => {
        if (hookHandlers.has(input.key)) throw new Error(`Worker Hook handler key is already registered: ${input.key}`)
        hookHandlers.set(input.key, input.handler)
        try {
          const id = await request<string>('hooks.register', {
            hookId: input.hookId,
            version: input.version,
            key: input.key,
            ...(input.suggestedOrder === undefined ? {} : { suggestedOrder: input.suggestedOrder }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          })
          return { dispose: async () => {
            if (hookHandlers.get(input.key) === input.handler) hookHandlers.delete(input.key)
            if (controller.signal.aborted) return
            await request('hook.handle.dispose', id)
          } }
        } catch (error) {
          hookHandlers.delete(input.key)
          throw error
        }
      },
      invoke: async <TResult extends JsonValue = JsonValue>(input: ExtensionHookInvokeInput): Promise<ExtensionHookInvocationResult<TResult>> => {
        return await request<ExtensionHookInvocationResult<TResult>>('hooks.invoke', input)
      },
      list: async (input?: ExtensionHookListInput) => {
        return await request<readonly import('@loom-studio/extension-sdk').ExtensionHookDescriptor[]>('hooks.list', input)
      },
    },
    timeline: { getTarget: () => request('timeline.getTarget') },
    notifications: {
      show: input => request('notifications.show', input),
      dismiss: id => request('notifications.dismiss', { id }),
    },
    tokens: { countText: input => request('tokens.countText', input) },
    logs: { query: input => request('logs.query', input) },
    assets: { url: id => request('assets.url', id) },
    files: { url: path => request('files.url', path) },
    records: { list: input => request('records.list', input), get: id => request('records.get', id) },
    configs: {
      list: input => request('configs.list', input), get: input => request('configs.get', input),
      upsert: input => request('configs.upsert', input),
      subscribe: (input, handler) => subscribe('configs.subscribe', { input }, handler),
    },
    state: { get: target => request('state.get', target), subscribe: (target, handler, onError) => subscribe('state.subscribe', { target }, handler, onError) },
    history: { project: input => request('history.project', input), extract: input => request('history.extract', input) },
    rpc: { call: (method, params) => request('rpc.call', { method, params }) },
  }
  function dispose() {
    if (controller.signal.aborted) return
    controller.abort()
    subscriptions.clear()
    for (const invocation of hookInvocations.values()) invocation.abort()
    hookInvocations.clear()
    hookHandlers.clear()
    client.dispose()
    port.removeEventListener('message', receive)
  }
  return { context, dispose }
}
