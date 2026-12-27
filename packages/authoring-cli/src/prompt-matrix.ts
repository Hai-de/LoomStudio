import { readFile } from 'node:fs/promises'
import { parseDocument } from 'yaml'
import type { JsonValue } from '@loom-studio/shared'
import { ValidationCliError } from './errors.js'
import { estimateTokens } from './lint.js'
import type { StudioRpcClient } from './studio-client.js'

export type PromptMatrixCase = {
  name: string
  input?: string
  state?: Record<string, JsonValue>
  activationFacts?: Record<string, JsonValue>
  expectContains?: string[]
  expectNotContains?: string[]
  expectMacro?: Record<string, string>
  expectTokenUnder?: number
}

export type PromptMatrixSpec = {
  card?: string
  preset?: string
  sessionId?: string
  title?: string
  cases: PromptMatrixCase[]
}

export type PromptMatrixDiff = {
  fromCase: string
  addedLines: string[]
  removedLines: string[]
  addedFragments: string[]
  removedFragments: string[]
  tokenDelta: number
}

export type PromptMatrixCaseResult = {
  name: string
  ok: boolean
  failures: string[]
  estimatedTokens: number
  messageCount: number
  fragmentIds: string[]
  diffFromPrevious?: PromptMatrixDiff
}

export type PromptMatrixRunResult = {
  ok: boolean
  totalCases: number
  passedCases: number
  failedCases: number
  timelineId?: string
  branchId?: string
  sessionId: string
  kept: boolean
  cases: PromptMatrixCaseResult[]
}

export type PromptMatrixBackend = {
  createNarrativeTimeline(input: {
    cardId: string
    agentPresetId?: string
    title?: string
  }): Promise<{ timeline: { id: string }; branch: { id: string } }>
  deleteNarrativeTimeline(input: { timelineId: string; permanent?: boolean }): Promise<unknown>
  createAgentSession(input: { agentPresetId: string; timelineId?: string; title?: string }): Promise<{ session: { id: string } }>
  deleteAgentSession(input: { agentSessionId: string }): Promise<unknown>
  getStateSnapshot(input: {
    target: { scope: 'timeline'; timelineId: string; branchId: string }
  }): Promise<{ snapshot?: { revisionId?: string }; revision?: { id: string }; revisionId?: string }>
  applyStateMutation(input: {
    target: { scope: 'timeline'; timelineId: string; branchId: string }
    expectedRevisionId: string
    operations: Array<{ op: 'set'; path: string; value: JsonValue }>
  }): Promise<unknown>
  previewAgentTurn(input: {
    agentSessionId: string
    input: string
    activationFacts?: Record<string, JsonValue>
    narrativeTarget?: { timelineId: string; branchId?: string }
  }): Promise<{
    messages: Array<{ role: string; content?: unknown }>
    projection?: {
      messages?: Array<{ role?: string; content?: unknown; fragmentIds?: string[] }>
      macros?: Record<string, unknown>
    }
    macros?: Record<string, unknown>
  }>
}

export function createStudioPromptMatrixBackend(client: StudioRpcClient): PromptMatrixBackend {
  return {
    createNarrativeTimeline: input => client.application.createNarrativeTimeline(input) as Promise<{ timeline: { id: string }; branch: { id: string } }>,
    deleteNarrativeTimeline: input => client.application.deleteNarrativeTimeline(input),
    createAgentSession: input => client.application.createAgentSession(input) as Promise<{ session: { id: string } }>,
    deleteAgentSession: input => client.application.deleteAgentSession(input),
    getStateSnapshot: input => client.application.getStateSnapshot(input) as Promise<{ snapshot?: { revisionId?: string }; revision?: { id: string }; revisionId?: string }>,
    applyStateMutation: input => client.application.applyStateMutation(input),
    previewAgentTurn: input => client.application.previewAgentTurn(input) as Promise<{
      messages: Array<{ role: string; content?: unknown }>
      projection?: {
        messages?: Array<{ role?: string; content?: unknown; fragmentIds?: string[] }>
        macros?: Record<string, unknown>
      }
      macros?: Record<string, unknown>
    }>,
  }
}

export function parsePromptMatrixYaml(text: string, sourcePath = 'prompt-matrix.yaml'): PromptMatrixSpec {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) {
    throw new ValidationCliError(
      `${sourcePath}: ${[...doc.errors, ...doc.warnings].map(e => e.message).join('; ')}`,
      'matrix.invalid_yaml',
    )
  }
  const raw = doc.toJS({ maxAliasCount: 0 })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationCliError(`${sourcePath}: Expected a YAML object`, 'matrix.invalid_schema')
  }
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.cases) || obj.cases.length === 0) {
    throw new ValidationCliError(`${sourcePath}: "cases" must be a non-empty array`, 'matrix.empty_cases')
  }
  const card = typeof obj.card === 'string' && obj.card.trim() ? obj.card.trim() : undefined
  const preset = typeof obj.preset === 'string' && obj.preset.trim() ? obj.preset.trim() : undefined
  const sessionId = typeof obj.sessionId === 'string' && obj.sessionId.trim() ? obj.sessionId.trim() : undefined
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined

  if (!sessionId && !preset) {
    throw new ValidationCliError(`${sourcePath}: Specify either "preset" or "sessionId"`, 'matrix.missing_target')
  }

  const cases: PromptMatrixCase[] = obj.cases.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationCliError(`${sourcePath}: cases[${idx}] must be an object`, 'matrix.invalid_case')
    }
    const c = item as Record<string, unknown>
    const name = typeof c.name === 'string' && c.name.trim() ? c.name.trim() : `case-${idx + 1}`
    return {
      name,
      ...(typeof c.input === 'string' ? { input: c.input } : {}),
      ...(c.state && typeof c.state === 'object' && !Array.isArray(c.state) ? { state: c.state as Record<string, JsonValue> } : {}),
      ...(c.activationFacts && typeof c.activationFacts === 'object' && !Array.isArray(c.activationFacts)
        ? { activationFacts: c.activationFacts as Record<string, JsonValue> }
        : {}),
      ...(Array.isArray(c.expectContains) ? { expectContains: c.expectContains.map(String) } : {}),
      ...(Array.isArray(c.expectNotContains) ? { expectNotContains: c.expectNotContains.map(String) } : {}),
      ...(c.expectMacro && typeof c.expectMacro === 'object' && !Array.isArray(c.expectMacro)
        ? { expectMacro: Object.fromEntries(Object.entries(c.expectMacro as Record<string, unknown>).map(([k, v]) => [k, String(v)])) }
        : {}),
      ...(typeof c.expectTokenUnder === 'number' && Number.isFinite(c.expectTokenUnder) ? { expectTokenUnder: c.expectTokenUnder } : {}),
    }
  })

  return {
    ...(card ? { card } : {}),
    ...(preset ? { preset } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(title ? { title } : {}),
    cases,
  }
}

export async function loadPromptMatrixFile(filePath: string): Promise<PromptMatrixSpec> {
  const text = await readFile(filePath, 'utf8')
  return parsePromptMatrixYaml(text, filePath)
}

function flattenMessages(messages: Array<{ role: string; content?: unknown }>): string {
  return messages
    .map(msg => {
      const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '')
      return `[${msg.role}]\n${content}`
    })
    .join('\n\n')
}

function computePromptDiff(
  fromCase: string,
  prevText: string,
  currText: string,
  prevFragments: string[],
  currFragments: string[],
  prevTokens: number,
  currTokens: number,
): PromptMatrixDiff {
  const prevLines = new Set(prevText.split('\n').map(l => l.trim()).filter(Boolean))
  const currLines = new Set(currText.split('\n').map(l => l.trim()).filter(Boolean))
  const addedLines = [...currLines].filter(line => !prevLines.has(line))
  const removedLines = [...prevLines].filter(line => !currLines.has(line))

  const prevFragSet = new Set(prevFragments)
  const currFragSet = new Set(currFragments)
  const addedFragments = [...currFragSet].filter(id => !prevFragSet.has(id))
  const removedFragments = [...prevFragSet].filter(id => !currFragSet.has(id))

  return {
    fromCase,
    addedLines,
    removedLines,
    addedFragments,
    removedFragments,
    tokenDelta: currTokens - prevTokens,
  }
}

export async function runPromptMatrix(
  backend: PromptMatrixBackend,
  spec: PromptMatrixSpec,
  options?: { keep?: boolean },
): Promise<PromptMatrixRunResult> {
  const keep = Boolean(options?.keep)
  let createdTimelineId: string | undefined
  let branchId: string | undefined
  let createdSessionId: string | undefined
  let sessionId = spec.sessionId

  try {
    if (!sessionId) {
      if (spec.card) {
        const created = await backend.createNarrativeTimeline({
          cardId: spec.card,
          ...(spec.preset ? { agentPresetId: spec.preset } : {}),
          title: spec.title ?? '[loom-author matrix]',
        })
        createdTimelineId = created.timeline.id
        branchId = created.branch.id
      }
      const createdSession = await backend.createAgentSession({
        agentPresetId: spec.preset!,
        ...(createdTimelineId ? { timelineId: createdTimelineId } : {}),
        title: spec.title ?? '[loom-author matrix]',
      })
      createdSessionId = createdSession.session.id
      sessionId = createdSessionId
    }

    const caseResults: PromptMatrixCaseResult[] = []
    let prevText: string | undefined
    let prevFragments: string[] = []
    let prevTokens = 0
    let prevName = ''

    for (const testCase of spec.cases) {
      if (testCase.state && Object.keys(testCase.state).length > 0) {
        if (!createdTimelineId || !branchId) {
          throw new ValidationCliError(
            `Case "${testCase.name}" declares "state" mutations, which requires a "card" in the matrix spec`,
            'matrix.state_requires_card',
          )
        }
        const target = { scope: 'timeline' as const, timelineId: createdTimelineId, branchId }
        const snapshot = await backend.getStateSnapshot({ target })
        const expectedRevisionId = snapshot.snapshot?.revisionId ?? snapshot.revision?.id ?? snapshot.revisionId
        if (!expectedRevisionId) {
          throw new Error(`Could not resolve state revisionId for timeline ${createdTimelineId}`)
        }
        const toJsonPointer = (rawPath: string): string => {
          if (rawPath === '' || rawPath.startsWith('/')) return rawPath
          return `/${rawPath
            .split('.')
            .map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1'))
            .join('/')}`
        }
        const operations = Object.entries(testCase.state).map(([path, value]) => ({
          op: 'set' as const,
          path: toJsonPointer(path),
          value,
        }))
        await backend.applyStateMutation({ target, expectedRevisionId, operations })
      }

      const preview = await backend.previewAgentTurn({
        agentSessionId: sessionId,
        input: testCase.input ?? '',
        ...(testCase.activationFacts ? { activationFacts: testCase.activationFacts } : {}),
        ...(createdTimelineId ? { narrativeTarget: { timelineId: createdTimelineId, ...(branchId ? { branchId } : {}) } } : {}),
      })

      const fullText = flattenMessages(preview.messages)
      const tokens = estimateTokens(fullText)
      const fragmentIds = (preview.projection?.messages ?? []).flatMap(m => m.fragmentIds ?? [])
      const macroMap = (preview.macros ?? preview.projection?.macros ?? {}) as Record<string, unknown>

      const failures: string[] = []
      for (const needle of testCase.expectContains ?? []) {
        if (!fullText.includes(needle)) {
          failures.push(`Expected prompt to contain ${JSON.stringify(needle)}`)
        }
      }
      for (const forbidden of testCase.expectNotContains ?? []) {
        if (fullText.includes(forbidden)) {
          failures.push(`Expected prompt NOT to contain ${JSON.stringify(forbidden)}`)
        }
      }
      for (const [macroName, expectedVal] of Object.entries(testCase.expectMacro ?? {})) {
        const resolved = macroMap[macroName]
        const resolvedStr = resolved !== undefined ? String(resolved) : undefined
        if (resolvedStr !== undefined) {
          if (!resolvedStr.includes(expectedVal)) {
            failures.push(`Expected macro "${macroName}" to include ${JSON.stringify(expectedVal)}, got ${JSON.stringify(resolvedStr)}`)
          }
        } else if (!fullText.includes(expectedVal)) {
          failures.push(`Expected expanded macro "${macroName}" value ${JSON.stringify(expectedVal)} in prompt`)
        }
      }
      if (testCase.expectTokenUnder !== undefined && tokens >= testCase.expectTokenUnder) {
        failures.push(`Estimated tokens ${tokens} exceeded budget ${testCase.expectTokenUnder}`)
      }

      const diffFromPrevious = prevText !== undefined
        ? computePromptDiff(prevName, prevText, fullText, prevFragments, fragmentIds, prevTokens, tokens)
        : undefined

      caseResults.push({
        name: testCase.name,
        ok: failures.length === 0,
        failures,
        estimatedTokens: tokens,
        messageCount: preview.messages.length,
        fragmentIds,
        ...(diffFromPrevious ? { diffFromPrevious } : {}),
      })

      prevText = fullText
      prevFragments = fragmentIds
      prevTokens = tokens
      prevName = testCase.name
    }

    const passedCases = caseResults.filter(c => c.ok).length
    const failedCases = caseResults.length - passedCases

    return {
      ok: failedCases === 0,
      totalCases: caseResults.length,
      passedCases,
      failedCases,
      ...(createdTimelineId ? { timelineId: createdTimelineId } : {}),
      ...(branchId ? { branchId } : {}),
      sessionId,
      kept: keep,
      cases: caseResults,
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
