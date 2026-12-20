import { readFile } from 'node:fs/promises'
import { parseDocument } from 'yaml'
import { formatEntityReference, type JsonObject, type JsonValue } from '@loom-studio/shared'
import { ValidationCliError } from './errors.js'
import type { StudioRpcClient } from './studio-client.js'

export type ScenarioFakeStep = Record<string, JsonValue>

export type ScenarioSeedMessage = {
  role: 'user' | 'assistant'
  content: string
}

export type ScenarioSetup = {
  initialState?: Record<string, JsonValue>
  seedMessages?: ScenarioSeedMessage[]
  openingId?: string
  autoApproveMutations?: boolean
  refreshCardScripts?: boolean
}

export type ScenarioTurnSpec = {
  name: string
  input: string
  fakeSteps?: ScenarioFakeStep[]
  activationFacts?: Record<string, JsonValue>
  expectState?: Record<string, JsonValue>
  expectMessageContains?: string[]
  expectMessageNotContains?: string[]
  expectNoErrorLogs?: boolean
  expectPromptDiffAdded?: string[]
  expectPromptDiffRemoved?: string[]
  expectError?: boolean
}

export type ScenarioSpec = {
  name: string
  card?: string
  preset: string
  title?: string
  setup?: ScenarioSetup
  turns: ScenarioTurnSpec[]
}

export type ScenarioTurnResult = {
  name: string
  ok: boolean
  runId?: string
  assistantText: string
  errorMessage?: string
  failures: string[]
  promptDiff?: {
    fromTurn: string
    addedLines: string[]
    removedLines: string[]
  }
  errorLogCount: number
}

export type ScenarioRunResult = {
  name: string
  ok: boolean
  totalTurns: number
  passedTurns: number
  failedTurns: number
  timelineId?: string
  branchId?: string
  sessionId: string
  kept: boolean
  keepUrl?: string
  finalState?: JsonObject
  turns: ScenarioTurnResult[]
}

export type ScenarioRunnerBackend = {
  createNarrativeTimeline(input: {
    cardId: string
    agentPresetId?: string
    title?: string
    openingId?: string
  }): Promise<{ timeline: { id: string }; branch: { id: string } }>
  importNarrativeHistory?(input: {
    cardId: string
    agentPresetId?: string
    title?: string
    messages: Array<{ role: 'user' | 'assistant'; content: string }>
  }): Promise<{ timeline: { id: string }; branch: { id: string } }>
  deleteNarrativeTimeline(input: { timelineId: string; permanent?: boolean }): Promise<unknown>
  createAgentSession(input: { agentPresetId: string; timelineId?: string; title?: string }): Promise<{ session: { id: string } }>
  deleteAgentSession(input: { agentSessionId: string }): Promise<unknown>
  getStateSnapshot(input: {
    target: { scope: 'timeline'; timelineId: string; branchId: string }
  }): Promise<{ snapshot?: { revisionId?: string; value?: JsonObject }; revision?: { id: string }; revisionId?: string }>
  applyStateMutation(input: {
    target: { scope: 'timeline'; timelineId: string; branchId: string }
    expectedRevisionId: string
    operations: Array<{ op: 'set'; path: string; value: JsonValue }>
  }): Promise<unknown>
  listLoomScriptMounts?(input?: { cardId?: string }): Promise<{ mounts?: Array<{ id: string; cardId?: string }> } | Array<{ id: string; cardId?: string }>>
  refreshLoomScriptMount?(input: { mountId: string }): Promise<unknown>
  invokeAgentTurn(input: {
    agentSessionId: string
    input: string
    activationFacts?: Record<string, JsonValue>
    narrativeTarget?: { timelineId: string; branchId?: string }
  }): Promise<{
    runId?: string
    output?: string
    entries?: { assistant?: { entry?: { content?: string } } }
    assistantMessage?: { content?: string }
    message?: { content?: string }
    entry?: { content?: string }
  }>
  observations: {
    list?(input?: Record<string, unknown>): Promise<{ records?: Array<{ id: string }> } | Array<{ id: string }>>
    get(input: { id: string }): Promise<{ children?: Array<{ id: string; kind: string }> } | null>
    getBuild(input: { id: string }): Promise<{ messages?: Array<{ role: string; content?: unknown }>; build?: { messages?: Array<{ role: string; content?: unknown }> } } | null>
  }
  logs: {
    list(input?: Record<string, unknown>): Promise<{ records?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>
  }
  fakeDebug: {
    registerScenario(input: { id: string; steps: ScenarioFakeStep[] }): Promise<unknown>
    unregisterScenario(input: { scenarioId: string }): Promise<unknown>
    bindExecution(input: { debugRunId: string; scenarioId: string; sessionId?: string }): Promise<unknown>
    disposeExecution(input: { debugRunId: string }): Promise<unknown>
  }
}

export function createStudioScenarioBackend(client: StudioRpcClient): ScenarioRunnerBackend {
  return {
    createNarrativeTimeline: input => client.application.createNarrativeTimeline(input) as Promise<{ timeline: { id: string }; branch: { id: string } }>,
    importNarrativeHistory: input => client.application.importNarrativeHistory(input) as Promise<{ timeline: { id: string }; branch: { id: string } }>,
    deleteNarrativeTimeline: input => client.application.deleteNarrativeTimeline(input),
    createAgentSession: input => client.application.createAgentSession(input) as Promise<{ session: { id: string } }>,
    deleteAgentSession: input => client.application.deleteAgentSession(input),
    getStateSnapshot: input => client.application.getStateSnapshot(input) as Promise<{
      snapshot?: { revisionId?: string; value?: JsonObject }
      revision?: { id: string }
      revisionId?: string
    }>,
    applyStateMutation: input => client.application.applyStateMutation(input),
    listLoomScriptMounts: input => client.application.listLoomScriptMounts(input) as Promise<{ mounts?: Array<{ id: string; cardId?: string }> }>,
    refreshLoomScriptMount: input => client.application.refreshLoomScriptMount(input),
    invokeAgentTurn: input => client.application.invokeAgentTurn(input) as Promise<{
      runId?: string
      output?: string
      entries?: { assistant?: { entry?: { content?: string } } }
      assistantMessage?: { content?: string }
      message?: { content?: string }
      entry?: { content?: string }
    }>,
    observations: {
      list: input => client.observations.list(input) as Promise<{ records?: Array<{ id: string }> } | Array<{ id: string }>>,
      get: input => client.observations.get(input) as Promise<{ children?: Array<{ id: string; kind: string }> } | null>,
      getBuild: input => client.observations.getBuild(input) as Promise<{ messages?: Array<{ role: string; content?: unknown }>; build?: { messages?: Array<{ role: string; content?: unknown }> } } | null>,
    },
    logs: {
      list: input => client.logs.list(input) as Promise<{ records?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>,
    },
    fakeDebug: {
      registerScenario: input => client.fakeDebug.registerScenario(input),
      unregisterScenario: input => client.fakeDebug.unregisterScenario(input),
      bindExecution: input => client.fakeDebug.bindExecution(input),
      disposeExecution: input => client.fakeDebug.disposeExecution(input),
    },
  }
}

export function buildKeepTimelineUrl(endpoint: string, timelineId: string, branchId?: string): string {
  const uri = formatEntityReference({
    kind: 'entity',
    type: 'timeline',
    id: timelineId,
    ...(branchId ? { branchId } : {}),
  })
  return `${endpoint.replace(/\/$/, '')}/?target=${encodeURIComponent(uri)}`
}

export function buildChaosScenario(options: { preset: string; card?: string; name?: string }): ScenarioSpec {
  return {
    name: options.name ?? 'chaos-resilience',
    preset: options.preset,
    ...(options.card ? { card: options.card } : {}),
    title: '[loom-author chaos]',
    turns: [
      {
        name: 'chaos-unclosed-tag-chunked-stream',
        input: '测试半截断标签与分块流式输出',
        fakeSteps: [
          {
            chunks: ['<status>HP: 80', ' | 正在遭遇干扰...', '\n正常正文仍可渲染'],
            delayMs: 5,
            finishReason: 'stop',
          },
        ],
        expectMessageContains: ['正常正文仍可渲染'],
      },
      {
        name: 'chaos-mid-stream-error',
        input: '测试流式中途故障注入',
        fakeSteps: [
          {
            chunks: ['信号突然中断—', '未送达部分'],
            error: {
              message: 'Simulated mid-stream provider disconnect',
              code: 'E_CHAOS_MID_STREAM',
              afterChunks: 1,
            },
          },
        ],
        expectError: true,
      },
    ],
  }
}

export function parseScenarioYaml(text: string, sourcePath = 'scenario.yaml'): ScenarioSpec {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) {
    throw new ValidationCliError(
      `${sourcePath}: ${[...doc.errors, ...doc.warnings].map(e => e.message).join('; ')}`,
      'scenario.invalid_yaml',
    )
  }
  const raw = doc.toJS({ maxAliasCount: 0 })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationCliError(`${sourcePath}: Expected a YAML object`, 'scenario.invalid_schema')
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.preset !== 'string' || !obj.preset.trim()) {
    throw new ValidationCliError(`${sourcePath}: "preset" is required`, 'scenario.missing_preset')
  }
  if (!Array.isArray(obj.turns) || obj.turns.length === 0) {
    throw new ValidationCliError(`${sourcePath}: "turns" must be a non-empty array`, 'scenario.empty_turns')
  }

  const setupRaw = obj.setup && typeof obj.setup === 'object' && !Array.isArray(obj.setup)
    ? obj.setup as Record<string, unknown>
    : undefined

  const setup: ScenarioSetup | undefined = setupRaw
    ? {
        ...(setupRaw.initialState && typeof setupRaw.initialState === 'object' && !Array.isArray(setupRaw.initialState)
          ? { initialState: setupRaw.initialState as Record<string, JsonValue> }
          : {}),
        ...(Array.isArray(setupRaw.seedMessages)
          ? {
              seedMessages: setupRaw.seedMessages
                .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
                .map(m => ({
                  role: m.role === 'assistant' ? 'assistant' as const : 'user' as const,
                  content: String(m.content ?? ''),
                })),
            }
          : {}),
        ...(typeof setupRaw.openingId === 'string' ? { openingId: setupRaw.openingId } : {}),
        ...(typeof setupRaw.autoApproveMutations === 'boolean' ? { autoApproveMutations: setupRaw.autoApproveMutations } : {}),
        ...(typeof setupRaw.refreshCardScripts === 'boolean' ? { refreshCardScripts: setupRaw.refreshCardScripts } : {}),
      }
    : undefined

  const turns: ScenarioTurnSpec[] = obj.turns.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationCliError(`${sourcePath}: turns[${idx}] must be an object`, 'scenario.invalid_turn')
    }
    const t = item as Record<string, unknown>
    if (typeof t.input !== 'string') {
      throw new ValidationCliError(`${sourcePath}: turns[${idx}].input must be a string`, 'scenario.missing_turn_input')
    }
    return {
      name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : `turn-${idx + 1}`,
      input: t.input,
      ...(Array.isArray(t.fakeSteps) ? { fakeSteps: t.fakeSteps as ScenarioFakeStep[] } : {}),
      ...(t.activationFacts && typeof t.activationFacts === 'object' && !Array.isArray(t.activationFacts)
        ? { activationFacts: t.activationFacts as Record<string, JsonValue> }
        : {}),
      ...(t.expectState && typeof t.expectState === 'object' && !Array.isArray(t.expectState)
        ? { expectState: t.expectState as Record<string, JsonValue> }
        : {}),
      ...(Array.isArray(t.expectMessageContains) ? { expectMessageContains: t.expectMessageContains.map(String) } : {}),
      ...(Array.isArray(t.expectMessageNotContains) ? { expectMessageNotContains: t.expectMessageNotContains.map(String) } : {}),
      ...(typeof t.expectNoErrorLogs === 'boolean' ? { expectNoErrorLogs: t.expectNoErrorLogs } : {}),
      ...(Array.isArray(t.expectPromptDiffAdded) ? { expectPromptDiffAdded: t.expectPromptDiffAdded.map(String) } : {}),
      ...(Array.isArray(t.expectPromptDiffRemoved) ? { expectPromptDiffRemoved: t.expectPromptDiffRemoved.map(String) } : {}),
      ...(typeof t.expectError === 'boolean' ? { expectError: t.expectError } : {}),
    }
  })

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'scenario',
    preset: obj.preset.trim(),
    ...(typeof obj.card === 'string' && obj.card.trim() ? { card: obj.card.trim() } : {}),
    ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim() } : {}),
    ...(setup ? { setup } : {}),
    turns,
  }
}

export async function loadScenarioFile(filePath: string): Promise<ScenarioSpec> {
  const text = await readFile(filePath, 'utf8')
  return parseScenarioYaml(text, filePath)
}

function toJsonPointer(rawPath: string): string {
  if (rawPath === '' || rawPath.startsWith('/')) return rawPath
  return `/${rawPath
    .split('.')
    .map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1'))
    .join('/')}`
}

function readStatePath(state: JsonObject | undefined, path: string): JsonValue | undefined {
  if (!state) return undefined
  const parts = path.startsWith('/') ? path.slice(1).split('/') : path.split('.')
  let cursor: JsonValue | undefined = state
  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) return undefined
    cursor = (cursor as JsonObject)[part]
  }
  return cursor
}

function flattenMessages(messages: Array<{ role: string; content?: unknown }>): string {
  return messages
    .map(m => `[${m.role}]\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')}`)
    .join('\n\n')
}

function diffPromptLines(prevText: string, currText: string): { addedLines: string[]; removedLines: string[] } {
  const prevSet = new Set(prevText.split('\n').map(l => l.trim()).filter(Boolean))
  const currSet = new Set(currText.split('\n').map(l => l.trim()).filter(Boolean))
  return {
    addedLines: [...currSet].filter(line => !prevSet.has(line)),
    removedLines: [...prevSet].filter(line => !currSet.has(line)),
  }
}

export async function runScenario(
  backend: ScenarioRunnerBackend,
  spec: ScenarioSpec,
  options?: { keep?: boolean; endpoint?: string },
): Promise<ScenarioRunResult> {
  const keep = Boolean(options?.keep)
  let createdTimelineId: string | undefined
  let branchId: string | undefined
  let createdSessionId: string | undefined

  try {
    // Optionally refresh dev card script mounts ONLY for the explicitly bound dev card
    if (spec.card && spec.setup?.refreshCardScripts !== false && backend.listLoomScriptMounts && backend.refreshLoomScriptMount) {
      const rawMounts = await backend.listLoomScriptMounts({ cardId: spec.card })
      const mounts = Array.isArray(rawMounts) ? rawMounts : (rawMounts?.mounts ?? [])
      for (const mount of mounts) {
        if (!mount.cardId || mount.cardId === spec.card) {
          await backend.refreshLoomScriptMount({ mountId: mount.id }).catch(() => undefined)
        }
      }
    }

    if (spec.card) {
      if (spec.setup?.seedMessages && spec.setup.seedMessages.length > 0 && backend.importNarrativeHistory) {
        const imported = await backend.importNarrativeHistory({
          cardId: spec.card,
          agentPresetId: spec.preset,
          title: spec.title ?? `[loom-author test] ${spec.name}`,
          messages: spec.setup.seedMessages,
        })
        createdTimelineId = imported.timeline.id
        branchId = imported.branch.id
      } else {
        const created = await backend.createNarrativeTimeline({
          cardId: spec.card,
          agentPresetId: spec.preset,
          title: spec.title ?? `[loom-author test] ${spec.name}`,
          ...(spec.setup?.openingId ? { openingId: spec.setup.openingId } : {}),
        })
        createdTimelineId = created.timeline.id
        branchId = created.branch.id
      }

      if (spec.setup?.initialState && Object.keys(spec.setup.initialState).length > 0) {
        const target = { scope: 'timeline' as const, timelineId: createdTimelineId, branchId }
        const snapshot = await backend.getStateSnapshot({ target })
        const expectedRevisionId = snapshot.snapshot?.revisionId ?? snapshot.revision?.id ?? snapshot.revisionId
        if (!expectedRevisionId) {
          throw new Error(`Could not resolve initial state revisionId for timeline ${createdTimelineId}`)
        }
        const operations = Object.entries(spec.setup.initialState).map(([path, value]) => ({
          op: 'set' as const,
          path: toJsonPointer(path),
          value,
        }))
        await backend.applyStateMutation({ target, expectedRevisionId, operations })
      }
    }

    const sessionCreated = await backend.createAgentSession({
      agentPresetId: spec.preset,
      ...(createdTimelineId ? { timelineId: createdTimelineId } : {}),
      title: spec.title ?? `[loom-author test] ${spec.name}`,
    })
    createdSessionId = sessionCreated.session.id

    const turnResults: ScenarioTurnResult[] = []
    let prevPromptText: string | undefined
    let prevTurnName = ''
    let finalState: JsonObject | undefined

    for (const [idx, turn] of spec.turns.entries()) {
      const scenarioId = `loom-author-scenario-${Date.now()}-${idx}`
      const debugRunId = `loom-author-debug-${Date.now()}-${idx}`
      const hasFakeSteps = Boolean(turn.fakeSteps && turn.fakeSteps.length > 0)

      if (hasFakeSteps) {
        await backend.fakeDebug.registerScenario({ id: scenarioId, steps: turn.fakeSteps! })
        await backend.fakeDebug.bindExecution({
          debugRunId,
          scenarioId,
          sessionId: createdSessionId,
        })
      }

      let runId: string | undefined
      let assistantText = ''
      let errorMessage: string | undefined
      const failures: string[] = []

      try {
        const response = await backend.invokeAgentTurn({
          agentSessionId: createdSessionId,
          input: turn.input,
          ...(turn.activationFacts ? { activationFacts: turn.activationFacts } : {}),
          ...(createdTimelineId ? { narrativeTarget: { timelineId: createdTimelineId, ...(branchId ? { branchId } : {}) } } : {}),
        })
        runId = response.runId
        assistantText = response.entries?.assistant?.entry?.content
          ?? response.output
          ?? response.assistantMessage?.content
          ?? response.message?.content
          ?? response.entry?.content
          ?? ''
        if (!runId && backend.observations.list) {
          const listed = await backend.observations.list({ kind: 'run', limit: 1 }).catch(() => null)
          const recs = Array.isArray(listed) ? listed : (listed?.records ?? [])
          runId = recs[0]?.id
        }
        if (turn.expectError) {
          failures.push('Expected turn to fail with an error, but it succeeded')
        }
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error)
        if (!turn.expectError) {
          failures.push(`Unexpected turn error: ${errorMessage}`)
        }
      } finally {
        if (hasFakeSteps) {
          await backend.fakeDebug.disposeExecution({ debugRunId }).catch(() => undefined)
          await backend.fakeDebug.unregisterScenario({ scenarioId }).catch(() => undefined)
        }
      }

      // Inspect compiled prompt build from observation for cross-turn Prompt Diff
      let currPromptText: string | undefined
      let promptDiff: ScenarioTurnResult['promptDiff']
      if (runId) {
        const obs = await backend.observations.get({ id: runId }).catch(() => null)
        const buildChild = obs?.children?.find(c => c.kind === 'build')
        if (buildChild) {
          const build = await backend.observations.getBuild({ id: buildChild.id }).catch(() => null)
          const buildMessages = build?.build?.messages ?? build?.messages
          if (buildMessages) {
            currPromptText = flattenMessages(buildMessages)
            if (prevPromptText !== undefined) {
              const diff = diffPromptLines(prevPromptText, currPromptText)
              promptDiff = { fromTurn: prevTurnName, ...diff }
            }
          }
        }
      }

      for (const needle of turn.expectMessageContains ?? []) {
        if (!assistantText.includes(needle)) {
          failures.push(`Expected assistant message to contain ${JSON.stringify(needle)}`)
        }
      }
      for (const forbidden of turn.expectMessageNotContains ?? []) {
        if (assistantText.includes(forbidden)) {
          failures.push(`Expected assistant message NOT to contain ${JSON.stringify(forbidden)}`)
        }
      }
      for (const added of turn.expectPromptDiffAdded ?? []) {
        const matched = promptDiff?.addedLines.some(line => line.includes(added))
          ?? Boolean(currPromptText?.includes(added))
        if (!matched) {
          failures.push(`Expected prompt diff to add ${JSON.stringify(added)}`)
        }
      }
      for (const removed of turn.expectPromptDiffRemoved ?? []) {
        const matched = promptDiff?.removedLines.some(line => line.includes(removed)) ?? false
        if (!matched) {
          failures.push(`Expected prompt diff to remove ${JSON.stringify(removed)}`)
        }
      }

      if (createdTimelineId && branchId) {
        const snapshot = await backend.getStateSnapshot({
          target: { scope: 'timeline', timelineId: createdTimelineId, branchId },
        })
        finalState = snapshot.snapshot?.value
        for (const [path, expectedValue] of Object.entries(turn.expectState ?? {})) {
          const actual = readStatePath(finalState, path)
          if (JSON.stringify(actual) !== JSON.stringify(expectedValue)) {
            failures.push(`Expected state "${path}" to equal ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actual)}`)
          }
        }
      }

      let errorLogCount = 0
      if (runId && turn.expectNoErrorLogs) {
        const rawLogs = await backend.logs.list({ level: 'error', limit: 100 }).catch(() => ({ records: [] }))
        const records = Array.isArray(rawLogs) ? rawLogs : (rawLogs?.records ?? [])
        const matchedErrors = records.filter(entry => {
          const data = (entry.data ?? {}) as Record<string, unknown>
          return data.runId === runId || entry.correlationId === runId
        })
        errorLogCount = matchedErrors.length
        if (errorLogCount > 0) {
          failures.push(`Expected no error logs for run ${runId}, found ${errorLogCount}`)
        }
      }

      turnResults.push({
        name: turn.name,
        ok: failures.length === 0,
        ...(runId ? { runId } : {}),
        assistantText,
        ...(errorMessage ? { errorMessage } : {}),
        failures,
        ...(promptDiff ? { promptDiff } : {}),
        errorLogCount,
      })

      if (currPromptText !== undefined) {
        prevPromptText = currPromptText
        prevTurnName = turn.name
      }
    }

    const passedTurns = turnResults.filter(t => t.ok).length
    const failedTurns = turnResults.length - passedTurns
    const keepUrl = keep && createdTimelineId && options?.endpoint
      ? buildKeepTimelineUrl(options.endpoint, createdTimelineId, branchId)
      : undefined

    return {
      name: spec.name,
      ok: failedTurns === 0,
      totalTurns: turnResults.length,
      passedTurns,
      failedTurns,
      ...(createdTimelineId ? { timelineId: createdTimelineId } : {}),
      ...(branchId ? { branchId } : {}),
      sessionId: createdSessionId,
      kept: keep,
      ...(keepUrl ? { keepUrl } : {}),
      ...(finalState ? { finalState } : {}),
      turns: turnResults,
    }
  } finally {
    if (!keep) {
      if (createdTimelineId) {
        await backend.deleteNarrativeTimeline({ timelineId: createdTimelineId, permanent: true }).catch(() => undefined)
      } else if (createdSessionId) {
        await backend.deleteAgentSession({ agentSessionId: createdSessionId }).catch(() => undefined)
      }
    }
  }
}
