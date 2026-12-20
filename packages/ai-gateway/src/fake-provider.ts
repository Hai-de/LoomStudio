import type { AssistantChatMessage, ChatMessage, ChatToolCall, JsonObject, JsonValue } from '@loom-studio/shared'
import { createId } from '@loom-studio/shared'
import type { TokenUsage } from '@loom-studio/shared/tokenizer/contracts'
import type { AiFunctionTool, AiGatewayEvent, AiGatewayResult } from './types.js'

export const officialFakeModelId = 'fake-echo-m0'

export type FakeScenarioAssertion = {
  lastUserIncludes?: string
  messagesContain?: string[]
  toolNamesInclude?: string[]
  toolResultFor?: {
    toolCallId?: string
    toolName?: string
    contentIncludes?: string
  }
}

export type FakeScenarioToolCall = {
  id: string
  name: string
  arguments: JsonObject | string
}

export type FakeScenarioStep = {
  id?: string
  expect?: FakeScenarioAssertion
  text?: string
  chunks?: string[]
  chunkDelayMs?: number
  delayMs?: number
  pauseBefore?: boolean
  pauseAfterChunk?: number
  toolCalls?: FakeScenarioToolCall[]
  finishReason?: 'stop' | 'length' | 'tool_call' | 'error'
  usage?: TokenUsage
  error?: {
    message: string
    code?: string
    afterChunks?: number
  }
}

export type FakeScenarioDefinition = {
  id: string
  version?: number
  description?: string
  steps: FakeScenarioStep[]
}

export type FakeExecutionStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed' | 'aborted'

export type FakePauseReason = 'checkpoint-before' | 'checkpoint-mid-stream' | 'manual-pause'

export type FakeExecutionSnapshot = {
  debugRunId: string
  scenarioId: string
  scenarioVersion?: number
  status: FakeExecutionStatus
  stepIndex: number
  totalSteps: number
  pauseReason?: FakePauseReason
  error?: string
  sessionId?: string
  runId?: string
  timelineId?: string
  matchedRunIds: string[]
}

export type FakeDebugMetadata = {
  scenarioId: string
  debugRunId: string
  stepIndex: number
  simulated: true
}

export type FakeExecuteChatInput = {
  runId?: string
  sessionId?: string
  timelineId?: string
  modelId?: string
  messages: ChatMessage[]
  tools?: AiFunctionTool[]
  delivery?: 'complete' | 'stream'
  onEvent?: (event: AiGatewayEvent) => void
  abortSignal?: AbortSignal
}

export type FakeExecuteChatResult = {
  result: AiGatewayResult
  debug: FakeDebugMetadata
}

export type FakeDebugController = {
  registerScenario(scenario: FakeScenarioDefinition): FakeScenarioDefinition
  unregisterScenario(scenarioId: string): boolean
  listScenarios(): FakeScenarioDefinition[]
  bindExecution(input: {
    debugRunId?: string
    scenarioId: string
    sessionId?: string
    runId?: string
    timelineId?: string
  }): FakeExecutionSnapshot
  getExecution(debugRunId: string): FakeExecutionSnapshot | undefined
  listExecutions(): FakeExecutionSnapshot[]
  pause(debugRunId: string): FakeExecutionSnapshot
  resume(debugRunId: string): FakeExecutionSnapshot
  step(debugRunId: string): FakeExecutionSnapshot
  abort(debugRunId: string, reason?: string): FakeExecutionSnapshot
  disposeExecution(debugRunId: string): boolean
  hasMatchingExecution(match: { runId?: string; sessionId?: string; timelineId?: string }): boolean
  executeChat(input: FakeExecuteChatInput): Promise<FakeExecuteChatResult | undefined>
}

type InternalExecution = {
  debugRunId: string
  scenarioId: string
  scenarioVersion?: number
  steps: FakeScenarioStep[]
  status: FakeExecutionStatus
  stepIndex: number
  pauseReason?: FakePauseReason
  error?: string
  sessionId?: string
  runId?: string
  timelineId?: string
  matchedRunIds: string[]
  manualPauseArmed: boolean
  stepOnceArmed: boolean
  abortController: AbortController
  resumeWaiters: Array<() => void>
}

export function createFakeDebugController(): FakeDebugController {
  const scenarios = new Map<string, FakeScenarioDefinition>()
  const executions = new Map<string, InternalExecution>()

  function toSnapshot(exec: InternalExecution): FakeExecutionSnapshot {
    return {
      debugRunId: exec.debugRunId,
      scenarioId: exec.scenarioId,
      ...(exec.scenarioVersion !== undefined ? { scenarioVersion: exec.scenarioVersion } : {}),
      status: exec.status,
      stepIndex: exec.stepIndex,
      totalSteps: exec.steps.length,
      ...(exec.pauseReason ? { pauseReason: exec.pauseReason } : {}),
      ...(exec.error ? { error: exec.error } : {}),
      ...(exec.sessionId ? { sessionId: exec.sessionId } : {}),
      ...(exec.runId ? { runId: exec.runId } : {}),
      ...(exec.timelineId ? { timelineId: exec.timelineId } : {}),
      matchedRunIds: [...exec.matchedRunIds],
    }
  }

  function requireExecution(debugRunId: string): InternalExecution {
    const exec = executions.get(debugRunId)
    if (!exec) throw new Error(`Fake debug execution not found: ${debugRunId}`)
    return exec
  }

  function releaseWaiters(exec: InternalExecution): void {
    const waiters = exec.resumeWaiters.splice(0, exec.resumeWaiters.length)
    for (const wake of waiters) wake()
  }

  function resolveExecution(match: { runId?: string; sessionId?: string; timelineId?: string }): InternalExecution | undefined {
    const active = [...executions.values()].filter(exec =>
      exec.status !== 'completed' && exec.status !== 'failed' && exec.status !== 'aborted',
    )
    if (match.runId) {
      const byRun = active.find(exec => exec.runId === match.runId)
      if (byRun) return byRun
    }
    if (match.sessionId) {
      const bySession = active.find(exec => exec.sessionId === match.sessionId && !exec.runId)
      if (bySession) return bySession
    }
    if (match.timelineId) {
      const byTimeline = active.find(exec => exec.timelineId === match.timelineId && !exec.runId && !exec.sessionId)
      if (byTimeline) return byTimeline
    }
    return undefined
  }

  async function waitCheckpoint(
    exec: InternalExecution,
    reason: FakePauseReason,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) throw createAbortError(signal.reason)
    exec.status = 'paused'
    exec.pauseReason = reason
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = exec.resumeWaiters.indexOf(onResume)
        if (index >= 0) exec.resumeWaiters.splice(index, 1)
        reject(createAbortError(signal.reason))
      }
      const onResume = () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      exec.resumeWaiters.push(onResume)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    exec.pauseReason = undefined
    exec.status = 'running'
  }

  return {
    registerScenario(scenario) {
      if (!scenario.id || !scenario.id.trim()) throw new Error('Fake scenario id is required')
      if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
        throw new Error(`Fake scenario must define at least one step: ${scenario.id}`)
      }
      const copy = structuredClone(scenario)
      scenarios.set(copy.id, copy)
      return structuredClone(copy)
    },

    unregisterScenario(scenarioId) {
      return scenarios.delete(scenarioId)
    },

    listScenarios() {
      return [...scenarios.values()].map(item => structuredClone(item))
    },

    bindExecution(input) {
      const scenario = scenarios.get(input.scenarioId)
      if (!scenario) throw new Error(`Fake scenario not found: ${input.scenarioId}`)
      const debugRunId = input.debugRunId?.trim() || createId('fake-debug')
      if (executions.has(debugRunId)) {
        throw new Error(`Fake debug execution already exists: ${debugRunId}`)
      }
      const exec: InternalExecution = {
        debugRunId,
        scenarioId: scenario.id,
        scenarioVersion: scenario.version,
        steps: structuredClone(scenario.steps),
        status: 'idle',
        stepIndex: 0,
        sessionId: input.sessionId,
        runId: input.runId,
        timelineId: input.timelineId,
        matchedRunIds: [],
        manualPauseArmed: false,
        stepOnceArmed: false,
        abortController: new AbortController(),
        resumeWaiters: [],
      }
      executions.set(debugRunId, exec)
      return toSnapshot(exec)
    },

    getExecution(debugRunId) {
      const exec = executions.get(debugRunId)
      return exec ? toSnapshot(exec) : undefined
    },

    listExecutions() {
      return [...executions.values()].map(toSnapshot)
    },

    pause(debugRunId) {
      const exec = requireExecution(debugRunId)
      if (exec.status === 'idle' || exec.status === 'running') {
        exec.manualPauseArmed = true
      }
      return toSnapshot(exec)
    },

    resume(debugRunId) {
      const exec = requireExecution(debugRunId)
      exec.manualPauseArmed = false
      exec.stepOnceArmed = false
      if (exec.status === 'paused') {
        releaseWaiters(exec)
      }
      return toSnapshot(exec)
    },

    step(debugRunId) {
      const exec = requireExecution(debugRunId)
      exec.manualPauseArmed = true
      exec.stepOnceArmed = true
      if (exec.status === 'paused') {
        releaseWaiters(exec)
      }
      return toSnapshot(exec)
    },

    abort(debugRunId, reason) {
      const exec = requireExecution(debugRunId)
      if (exec.status !== 'completed' && exec.status !== 'failed' && exec.status !== 'aborted') {
        exec.status = 'aborted'
        exec.pauseReason = undefined
        exec.error = reason ?? 'aborted'
        exec.abortController.abort(createAbortError(reason ?? 'Fake debug execution aborted'))
        releaseWaiters(exec)
      }
      return toSnapshot(exec)
    },

    disposeExecution(debugRunId) {
      const exec = executions.get(debugRunId)
      if (!exec) return false
      if (!exec.abortController.signal.aborted) {
        exec.abortController.abort(createAbortError('Fake debug execution disposed'))
      }
      releaseWaiters(exec)
      return executions.delete(debugRunId)
    },

    hasMatchingExecution(match) {
      return Boolean(resolveExecution(match))
    },

    async executeChat(input) {
      const exec = resolveExecution({
        runId: input.runId,
        sessionId: input.sessionId,
        timelineId: input.timelineId,
      })
      if (!exec) return undefined

      const currentStepIndex = exec.stepIndex
      const step = exec.steps[currentStepIndex]
      if (!step) {
        const message = `Fake scenario "${exec.scenarioId}" exhausted at step ${currentStepIndex} (total ${exec.steps.length})`
        exec.status = 'failed'
        exec.error = message
        throw new Error(message)
      }

      if (input.runId && !exec.matchedRunIds.includes(input.runId)) {
        exec.matchedRunIds.push(input.runId)
      }

      const combinedSignal = input.abortSignal
        ? AbortSignal.any([exec.abortController.signal, input.abortSignal])
        : exec.abortController.signal

      exec.status = 'running'
      try {
        if (step.expect) {
          assertFakeExpectation(exec.scenarioId, currentStepIndex, step.expect, input.messages, input.tools)
        }

        if (step.pauseBefore || exec.manualPauseArmed) {
          const reason: FakePauseReason = step.pauseBefore ? 'checkpoint-before' : 'manual-pause'
          if (!exec.stepOnceArmed) exec.manualPauseArmed = false
          await waitCheckpoint(exec, reason, combinedSignal)
        }

        if (step.delayMs && step.delayMs > 0) {
          await sleepAbortable(step.delayMs, combinedSignal)
        }

        const runId = input.runId ?? exec.debugRunId
        const isStream = input.delivery === 'stream' && typeof input.onEvent === 'function'
        const chunks = step.chunks ?? (step.text !== undefined ? [step.text] : [])

        if (step.error && (step.error.afterChunks === undefined || step.error.afterChunks <= 0)) {
          throw createScenarioError(step.error.message, step.error.code)
        }

        let emittedText = ''
        for (let idx = 0; idx < chunks.length; idx += 1) {
          if (combinedSignal.aborted) throw createAbortError(combinedSignal.reason)
          const chunk = chunks[idx]!
          emittedText += chunk
          if (isStream && chunk.length > 0) {
            input.onEvent!({ type: 'text-delta', runId, delta: chunk })
          }
          if (step.error?.afterChunks !== undefined && idx + 1 >= step.error.afterChunks) {
            throw createScenarioError(step.error.message, step.error.code)
          }
          if (step.pauseAfterChunk !== undefined && idx === step.pauseAfterChunk) {
            await waitCheckpoint(exec, 'checkpoint-mid-stream', combinedSignal)
          }
          if (step.chunkDelayMs && step.chunkDelayMs > 0 && idx < chunks.length - 1) {
            await sleepAbortable(step.chunkDelayMs, combinedSignal)
          }
        }

        const toolCalls: ChatToolCall[] | undefined = step.toolCalls?.length
          ? step.toolCalls.map(call => ({
              id: call.id,
              type: 'function' as const,
              function: {
                name: call.name,
                arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments),
              },
            }))
          : undefined

        if (isStream && toolCalls?.length) {
          for (const call of toolCalls) {
            if (combinedSignal.aborted) throw createAbortError(combinedSignal.reason)
            input.onEvent!({
              type: 'tool-input-delta',
              runId,
              toolCallId: call.id,
              toolName: call.function.name,
              delta: call.function.arguments,
            })
          }
        }

        const text = chunks.length > 0 ? emittedText : (step.text ?? '')
        const finishReason = step.finishReason ?? (toolCalls?.length ? 'tool_call' : 'stop')
        const usage: TokenUsage = step.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
        const providerCallId = createId('provider-call')
        const message: AssistantChatMessage = {
          role: 'assistant',
          ...(text.length > 0 || !toolCalls?.length ? { content: text } : {}),
          ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
        }

        exec.stepIndex = currentStepIndex + 1
        exec.status = exec.stepIndex >= exec.steps.length ? 'completed' : 'idle'

        return {
          result: {
            provider: 'fake',
            model: input.modelId ?? officialFakeModelId,
            message,
            text,
            finishReason,
            usage,
            providerCallId,
            raw: {
              id: providerCallId,
              object: 'chat.completion',
              model: input.modelId ?? officialFakeModelId,
              debug: {
                scenarioId: exec.scenarioId,
                debugRunId: exec.debugRunId,
                stepIndex: currentStepIndex,
                simulated: true,
              },
            },
          },
          debug: {
            scenarioId: exec.scenarioId,
            debugRunId: exec.debugRunId,
            stepIndex: currentStepIndex,
            simulated: true,
          },
        }
      } catch (error) {
        const aborted = combinedSignal.aborted || (error instanceof Error && error.name === 'AbortError')
        exec.status = aborted ? 'aborted' : 'failed'
        exec.pauseReason = undefined
        exec.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    },
  }
}

function assertFakeExpectation(
  scenarioId: string,
  stepIndex: number,
  expect: FakeScenarioAssertion,
  messages: ChatMessage[],
  tools?: AiFunctionTool[],
): void {
  const prefix = `Fake scenario "${scenarioId}" step ${stepIndex} expectation failed`

  if (expect.lastUserIncludes !== undefined) {
    const lastUser = [...messages].reverse().find(item => item.role === 'user')
    const content = lastUser && 'content' in lastUser && typeof lastUser.content === 'string' ? lastUser.content : ''
    if (!content.includes(expect.lastUserIncludes)) {
      throw new Error(`${prefix}: last user message does not include "${expect.lastUserIncludes}"`)
    }
  }

  if (expect.messagesContain?.length) {
    const combined = messages
      .map(item => ('content' in item && typeof item.content === 'string' ? item.content : ''))
      .join('\n')
    for (const needle of expect.messagesContain) {
      if (!combined.includes(needle)) {
        throw new Error(`${prefix}: messages do not contain "${needle}"`)
      }
    }
  }

  if (expect.toolNamesInclude?.length) {
    const declared = new Set((tools ?? []).map(tool => tool.name))
    for (const name of expect.toolNamesInclude) {
      if (!declared.has(name)) {
        throw new Error(`${prefix}: declared tools do not include "${name}"`)
      }
    }
  }

  if (expect.toolResultFor) {
    const { toolCallId, toolName, contentIncludes } = expect.toolResultFor
    const matchedCallIds = new Set<string>()
    if (toolCallId) matchedCallIds.add(toolCallId)
    if (toolName) {
      for (const message of messages) {
        if (message.role === 'assistant' && message.tool_calls) {
          for (const call of message.tool_calls) {
            if (call.function.name === toolName) matchedCallIds.add(call.id)
          }
        }
      }
    }
    const toolMessages = messages.filter((item): item is Extract<ChatMessage, { role: 'tool' }> => item.role === 'tool')
    const matched = toolMessages.find(item => {
      if (matchedCallIds.size > 0 && !matchedCallIds.has(item.tool_call_id)) return false
      if (contentIncludes !== undefined && !item.content.includes(contentIncludes)) return false
      return true
    })
    if (!matched) {
      throw new Error(
        `${prefix}: missing tool result`
        + `${toolCallId ? ` for callId "${toolCallId}"` : ''}`
        + `${toolName ? ` for tool "${toolName}"` : ''}`
        + `${contentIncludes !== undefined ? ` containing "${contentIncludes}"` : ''}`,
      )
    }
  }
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const message = typeof reason === 'string' && reason.length > 0 ? reason : 'Aborted'
  return Object.assign(new Error(message), { name: 'AbortError' })
}

function createScenarioError(message: string, code?: string): Error {
  return Object.assign(new Error(message), code ? { code } : {})
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError(signal.reason))
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError(signal.reason))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function createOfficialFakeChatCompletion(input: {
  id: string
  messages: JsonValue
}): { completion: JsonObject; text: string } {
  const text = `Agent draft: ${readLastUserText(input.messages)}`
  return {
    text,
    completion: {
      id: input.id,
      object: 'chat.completion',
      created: 0,
      model: officialFakeModelId,
      choices: [{
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: 'stop',
      }],
      usage: {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      },
    },
  }
}

function readLastUserText(messages: JsonValue): string {
  if (!Array.isArray(messages)) throw new Error('Fake Chat Completion input requires messages')
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (
      message
      && typeof message === 'object'
      && !Array.isArray(message)
      && message.role === 'user'
    ) {
      if (typeof message.content === 'string') return message.content
      if (Array.isArray(message.content) && message.content.length > 0) {
        const first = message.content[0]
        if (first && typeof first === 'object' && 'type' in first && first.type === 'text' && 'text' in first && typeof first.text === 'string') {
          return first.text
        }
      }
    }
  }
  throw new Error('Fake Chat Completion input requires a user message with string content')
}
