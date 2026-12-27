import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { officialFakeModelId, type FakeScenarioDefinition } from '@loom-studio/ai-gateway'
import {
  createAgentToolRegistry,
  createApplicationRuntime,
  type ToolDefinition,
  type ToolRuntimeRegistration,
} from '@loom-studio/application-runtime'
import {
  createAgentStore,
  createNarrativeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import {
  buildChaosScenario,
  parseScenarioYaml,
  runScenario,
  type ScenarioRunnerBackend,
} from '@loom-studio/authoring-cli'
import { describe, expect, it, onTestFinished } from 'vitest'

function createInProcessScenarioWorld() {
  let nextId = 0
  let nextTime = 0
  const createId = (prefix: string) => `${prefix}-${++nextId}`
  const now = () => `2026-12-20T02:00:${String(nextTime++).padStart(2, '0')}.000Z`
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-wp06-scenario-'))
  const blobs = createBlobStore({ engine, rootDirectory, createId, now })
  onTestFinished(async () => {
    await engine.close()
    rmSync(rootDirectory, { recursive: true, force: true })
  })
  const documents = createSqliteDocumentStore({ engine })
  const agents = createAgentStore({ engine, createId, now })
  const narratives = createNarrativeStore({ engine, createId, now })
  const promptResources = createPromptResourceStore({ engine, createId, now })

  let activeTarget: { timelineId: string; branchId: string } | undefined
  let runtimeRef: ReturnType<typeof createApplicationRuntime> | undefined

  const unlockTool: ToolDefinition = {
    id: 'test/unlock_secret_flag',
    owner: { namespace: 'test' },
    name: 'unlock_secret_flag',
    description: 'Set timeline.flags.kv_secret to true',
    input: {
      kind: 'structured',
      schema: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        required: ['reason'],
      },
    },
    prompt: { provider: { order: 1 } },
  }
  const unlockRegistration: ToolRuntimeRegistration = {
    toolId: unlockTool.id,
    execute: async ({ invocation }) => {
      if (!activeTarget || !runtimeRef) {
        return {
          invocationId: invocation.id,
          toolId: invocation.toolId,
          status: 'failed',
          content: [{ type: 'text', text: 'no active timeline' }],
        }
      }
      const snap = await runtimeRef.getStateSnapshot({ target: { scope: 'timeline', ...activeTarget } })
      await runtimeRef.applyStateMutation({
        target: { scope: 'timeline', ...activeTarget },
        expectedRevisionId: snap.snapshot.revisionId,
        operations: [{ op: 'set', path: '/flags', value: { kv_secret: true } }],
      })
      return {
        invocationId: invocation.id,
        toolId: invocation.toolId,
        status: 'completed',
        content: [{ type: 'text', text: JSON.stringify({ ok: true, unlocked: true }) }],
      }
    },
  }

  const runtime = createApplicationRuntime({
    blobs,
    agents,
    agentTools: createAgentToolRegistry([unlockTool], [unlockRegistration]),
    dataEngine: engine,
    documents,
    narratives,
    promptResources,
  })
  runtimeRef = runtime

  const backend: ScenarioRunnerBackend = {
    createNarrativeTimeline: async input => {
      const created = await runtime.createNarrativeTimeline(input)
      activeTarget = { timelineId: created.timeline.id, branchId: created.branch.id }
      return created
    },
    deleteNarrativeTimeline: input => runtime.deleteNarrativeTimeline(input),
    createAgentSession: input => runtime.createAgentSession(input),
    deleteAgentSession: input => runtime.deleteAgentSession(input),
    getStateSnapshot: input => runtime.getStateSnapshot(input),
    applyStateMutation: input => runtime.applyStateMutation(input),
    invokeAgentTurn: async input => {
      const result = await runtime.invokeAgentTurn(input)
      return {
        entries: result.entries as { assistant?: { entry?: { content?: string } } },
      }
    },
    observations: {
      list: input => runtime.listObservations(input as Parameters<typeof runtime.listObservations>[0]) as Promise<{ records?: Array<{ id: string }> }>,
      get: input => runtime.getObservation(input) as Promise<{ children?: Array<{ id: string; kind: string }> } | null>,
      getBuild: input => runtime.getObservationBuild(input) as Promise<{ messages?: Array<{ role: string; content?: unknown }> } | null>,
    },
    logs: {
      list: async () => ({ records: [] }),
    },
    fakeDebug: {
      registerScenario: async input => {
        runtime.extensionPorts.fakeDebug.registerScenario(input as unknown as FakeScenarioDefinition)
      },
      unregisterScenario: async input => {
        runtime.extensionPorts.fakeDebug.unregisterScenario(input.scenarioId)
      },
      bindExecution: async input => {
        runtime.extensionPorts.fakeDebug.bindExecution(input)
      },
      disposeExecution: async input => {
        runtime.extensionPorts.fakeDebug.disposeExecution(input.debugRunId)
      },
    },
  }

  return { runtime, backend, unlockToolId: unlockTool.id }
}

async function setupPlotGateWorld(
  runtime: ReturnType<typeof createInProcessScenarioWorld>['runtime'],
  unlockToolId: string,
) {
  await runtime.initialize()

  // Register dynamic plot gate macro: unlocked ONLY when timeline.flags.kv_secret === true
  runtime.extensionPorts.macroProviders.register({
    id: 'test.wp06.secret_plot_gate',
    name: 'secret_plot_gate',
    sourceLabel: 'WP-06 Plot Gate',
    resolve: context => {
      const flags = (context.timeline?.flags ?? {}) as Record<string, unknown>
      return flags.kv_secret === true ? '[隐藏剧情解锁] 密室机关已启动！' : ''
    },
  })

  const provider = await runtime.createProviderProfile({
    providerExtensionId: 'official.fake',
    displayName: 'Fake',
    config: {},
    enabledModelIds: [officialFakeModelId],
  })

  const presetRes = await runtime.createPromptResource({ resourceKind: 'preset', name: 'WP-06 Preset' })
  const systemMsg = presetRes.resource.rootNode.children!.find(
    node => node.kind === 'message' && node.capabilities?.roleHint === 'system',
  )!
  await runtime.createPromptResourceAsset({
    resourceId: presetRes.resource.id,
    targetAssetId: systemMsg.id,
    position: 'inside',
    asset: {
      id: `${presetRes.resource.id}.gate`,
      label: 'Plot Gate Block',
      category: 'preset',
      kind: 'entry',
      body: '剧情状态：{{secret_plot_gate}}',
    },
  })
  await runtime.replacePresetToolMounts({
    presetId: presetRes.resource.id,
    expectedMountIds: (await runtime.listPresetToolMounts({ presetId: presetRes.resource.id })).mounts.map(m => m.id),
    mounts: [{ toolId: unlockToolId, orderIndex: 0, defaultEnabled: true, provider: { order: 0 } }],
  })
  const latestPreset = await runtime.getPromptResource({ resourceId: presetRes.resource.id })
  const preset = (await runtime.updateAgentPreset({
    name: 'WP-06 Preset',
    agentPresetId: presetRes.resource.id,
    expectedVersion: latestPreset.resource.version,
    model: { providerProfileId: provider.providerProfile.id, modelId: officialFakeModelId },
  })).agentPreset

  const card = (await runtime.createCard({
    name: 'Secret Chamber',
    opening: '你站在尘封的石门前。',
  })).card

  return { card, preset }
}

describe('WP-06 real-chain scenario runner + --keep URL + --chaos', () => {
  it('runs Turn 1 tool mutation -> verifies Turn 2 Prompt Diff unlocks secret plot + generates --keep URL', async () => {
    const { runtime, backend, unlockToolId } = createInProcessScenarioWorld()
    const { card, preset } = await setupPlotGateWorld(runtime, unlockToolId)

    const yamlText = [
      'name: secret-chamber-unlock-loop',
      `card: ${card.id}`,
      `preset: ${preset.id}`,
      'setup:',
      '  initialState:',
      '    flags: { kv_secret: false }',
      'turns:',
      '  - name: turn-1-trigger-tool',
      '    input: "按下石墙上的隐藏按钮"',
      '    fakeSteps:',
      '      - chunks: ["正在触发机关..."]',
      '        toolCalls:',
      '          - id: call-unlock-1',
      '            name: unlock_secret_flag',
      '            arguments: { reason: "player pressed hidden stone" }',
      '        finishReason: tool_call',
      '      - chunks: ["石墙发出低沉的机括声。"]',
      '        expect:',
      '          toolResultFor:',
      '            toolCallId: call-unlock-1',
      '            toolName: unlock_secret_flag',
      '            contentIncludes: "\\"unlocked\\":true"',
      '        finishReason: stop',
      '    expectState:',
      '      flags.kv_secret: true',
      '    expectMessageContains:',
      '      - "机括声"',
      '    expectNoErrorLogs: true',
      '  - name: turn-2-verify-prompt-unlock',
      '    input: "推开石门"',
      '    fakeSteps:',
      '      - chunks: ["石门缓缓开启，密室出现在眼前。"]',
      '        finishReason: stop',
      '    expectPromptDiffAdded:',
      '      - "[隐藏剧情解锁] 密室机关已启动！"',
      '    expectMessageContains:',
      '      - "密室出现在眼前"',
    ].join('\n')

    const spec = parseScenarioYaml(yamlText)
    const testOrigin = ['http:', '', '127.0.0.1:4321'].join('/')
    const result = await runScenario(backend, spec, { keep: true, endpoint: testOrigin })

    expect(result.turns.map(t => ({ name: t.name, failures: t.failures, error: t.errorMessage }))).toEqual([
      { name: 'turn-1-trigger-tool', failures: [], error: undefined },
      { name: 'turn-2-verify-prompt-unlock', failures: [], error: undefined },
    ])
    expect(result.ok).toBe(true)
    expect(result.passedTurns).toBe(2)
    expect(result.kept).toBe(true)
    expect(result.timelineId).toBeTruthy()
    expect(result.keepUrl).toContain('/?target=')
    expect(decodeURIComponent(result.keepUrl!)).toContain(result.timelineId!)
    expect(result.turns[1]?.promptDiff?.addedLines.some(l => l.includes('[隐藏剧情解锁] 密室机关已启动！'))).toBe(true)
  })

  it('runs built-in --chaos scenario and cleans up debug timeline by default', async () => {
    const { runtime, backend, unlockToolId } = createInProcessScenarioWorld()
    const { card, preset } = await setupPlotGateWorld(runtime, unlockToolId)

    const chaosSpec = buildChaosScenario({ preset: preset.id, card: card.id })
    const result = await runScenario(backend, chaosSpec, { keep: false })

    expect(result.ok).toBe(true)
    expect(result.passedTurns).toBe(2)
    expect(result.turns[0]?.assistantText).toContain('正常正文仍可渲染')
    expect(result.turns[1]?.errorMessage).toContain('Simulated mid-stream provider disconnect')
    expect((await runtime.listNarrativeTimelines()).timelines).toHaveLength(0)
  })
})
