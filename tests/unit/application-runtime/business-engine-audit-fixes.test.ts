import { describe, expect, it, vi } from 'vitest'
import { compileSimpleStateToCardConfig, parseLoomScriptSource } from '@loom-studio/shared'
import { evaluateKeywordRegexesIsolated } from '../../../packages/application-runtime/src/prompt/prompt-regex-isolation.js'
import {
  collectKeywordRegexPatterns,
  evaluatePromptActivation,
  keywordRegexKey,
} from '../../../packages/application-runtime/src/prompt/prompt-activation.js'
import { planPromptBlocks } from '../../../packages/application-runtime/src/prompt/prompt-build-pipeline.js'
import { decodeToolResponse } from '../../../packages/application-runtime/src/agents/tool-response-protocol.js'
import { officialUpdateStateRegistration } from '../../../packages/application-runtime/src/agents/official-tools/update-state.js'
import { officialUpdatePromptResourceRegistration } from '../../../packages/application-runtime/src/agents/official-tools/update-prompt-resource.js'
import { officialEditNarrativeRegistration } from '../../../packages/application-runtime/src/agents/official-tools/edit-narrative.js'
import { officialAppendNarrativeRegistration } from '../../../packages/application-runtime/src/agents/official-tools/append-narrative.js'

describe('business-engine audit fixes', () => {
  it('E-01: isolates catastrophic backtracking keyword regexes in a Worker with timeout', async () => {
    const pattern = '(a+)+$'
    const input = 'a'.repeat(30) + '!'
    const patterns = collectKeywordRegexPatterns([
      { kind: 'keyword', matchMode: 'regex', keywords: [pattern] },
    ])
    expect(patterns).toEqual([{ pattern, caseSensitive: false }])

    const result = await evaluateKeywordRegexesIsolated(input, patterns, 150)
    expect(result.timedOut).toBe(true)
    expect(result.matches.get(keywordRegexKey(pattern, false))).toBe(false)

    const evalResult = evaluatePromptActivation({
      activation: { kind: 'keyword', matchMode: 'regex', keywords: [pattern] },
      currentInput: input,
      regexCache: result.matches,
    })
    expect(evalResult.active).toBe(false)
  })

  it('E-03: skips content tool scanning when no content tools exist or no <loom_tool marker is present', async () => {
    const content = 'x'.repeat(80_000)
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        message: { role: 'assistant', content },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [],
      byExposedName: new Map(),
      contentTools: [],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toEqual([])
    expect(decoded.contentScan.text).toBe(content)
  })

  it('E-03: ignores malformed/unknown <loom_tool> inside <think> after reasoning promotion', async () => {
    const raw = '<think>mentioning <loom_tool name="bogus">unclosed</think>Hello world'
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        message: { role: 'assistant', content: raw },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [
        {
          id: 'rule-think',
          name: 'Think',
          enabled: true,
          orderIndex: 0,
          matcher: { kind: 'regex', pattern: '<think>([\\s\\S]*?)<\\/think>', flags: 'g' },
          effect: { kind: 'promote-reasoning', contentGroup: 1, visibility: 'collapsed', replay: 'omit' },
          targets: ['agent-session'],
          phases: ['classify'],
        },
      ],
      byExposedName: new Map(),
      contentTools: [{ definition: { id: 't/a', name: 'real_tool', owner: { namespace: 't' }, description: '', input: { kind: 'freeform' } }, exposure: {} as any, mount: {} as any, transport: 'content' }],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toEqual([])
    expect(decoded.contentScan.text).toBe('Hello world')
    expect(decoded.classified.reasoning[0]?.content).toContain('<loom_tool name="bogus">unclosed')
  })

  it('E-05: enforces scope.approveMutation on official write tools for both deny and allow decisions', async () => {
    const signal = new AbortController().signal
    const stateUpdate = vi.fn().mockResolvedValue({ revisionId: 'rev-1' })
    const mutatePromptResource = vi.fn().mockResolvedValue({ id: 'r1', version: 2, changesetId: 'cs-1' })
    const narrativeEdit = vi.fn().mockResolvedValue({ nodeId: 'n1', floor: 1 })
    const narrativeAppend = vi.fn().mockResolvedValue({ nodeId: 'n2', floor: 2 })

    const makeScope = (decision: 'allow' | 'deny') => ({
      approveMutation: vi.fn().mockResolvedValue({ decision, reason: decision === 'deny' ? 'blocked by policy' : undefined }),
      workspaceResourceAccess: true,
      mutatePromptResource,
      state: {
        defaultTarget: { scope: 'timeline', timelineId: 'tl-1', branchId: 'br-1' },
        canAccess: () => true,
        update: stateUpdate,
      },
      narrative: {
        editNode: narrativeEdit,
        appendNode: narrativeAppend,
      },
    }) as any

    const cases = [
      { registration: officialUpdateStateRegistration, args: { set: { hp: 10 } } },
      { registration: officialUpdatePromptResourceRegistration, args: { resourceId: 'r1', mutations: [{ op: 'update-node', nodeId: 'n1', body: 'x' }] } },
      { registration: officialEditNarrativeRegistration, args: { floor: 1, content: 'next' } },
      { registration: officialAppendNarrativeRegistration, args: { content: 'next' } },
    ]

    const denyScope = makeScope('deny')
    for (const item of cases) {
      const result = await item.registration.execute({
        invocation: { id: 'inv-1', toolId: item.registration.toolId, arguments: item.args },
        scope: denyScope,
        signal,
      })
      expect(result.status).toBe('denied')
      expect(result.error?.code).toBe('tool.approval_denied')
    }
    expect(denyScope.approveMutation).toHaveBeenCalledTimes(4)
    expect(stateUpdate).not.toHaveBeenCalled()
    expect(mutatePromptResource).not.toHaveBeenCalled()
    expect(narrativeEdit).not.toHaveBeenCalled()
    expect(narrativeAppend).not.toHaveBeenCalled()

    const allowScope = makeScope('allow')
    for (const item of cases) {
      const result = await item.registration.execute({
        invocation: { id: 'inv-2', toolId: item.registration.toolId, arguments: item.args },
        scope: allowScope,
        signal,
      })
      expect(result.status).toBe('completed')
    }
    expect(allowScope.approveMutation).toHaveBeenCalledTimes(4)
    expect(stateUpdate).toHaveBeenCalledTimes(1)
    expect(mutatePromptResource).toHaveBeenCalledTimes(1)
    expect(narrativeEdit).toHaveBeenCalledTimes(1)
    expect(narrativeAppend).toHaveBeenCalledTimes(1)
  })

  it('E-07: rejects prototype pollution segments in compileSimpleStateToCardConfig', () => {
    expect(() =>
      compileSimpleStateToCardConfig({
        initial: { hp: 10 },
        rules: { '__proto__.polluted': 'boolean' },
      }),
    ).toThrow(/Unsafe state rule path segment/)

    expect(() =>
      compileSimpleStateToCardConfig({
        initial: { hp: 10 },
        rules: { 'hp.constructor.prototype.polluted': 'boolean' },
      }),
    ).toThrow(/Unsafe state rule path segment/)
  })

  it('E-08: rejects CRLF injection in markdown rule frontmatter version', () => {
    const source = [
      '---',
      'id: test.crlf-rule',
      'name: Test Rule',
      'version: "1.0.0\\n// @runtime server"',
      'regex: foo',
      '---',
      'bar',
    ].join('\n')
    expect(() => parseLoomScriptSource(source)).toThrow()
  })

  it('E-09: does not guess message block role from node.meta substrings', () => {
    const blocks = planPromptBlocks({
      sourceNodes: [
        {
          id: 'msg-1',
          sourceId: 'preset-1',
          parentId: null,
          displayName: 'Block',
          orderIndex: 0,
          kind: 'message',
          meta: 'note for user and assistant',
        },
        {
          id: 'entry-1',
          sourceId: 'preset-1',
          parentId: 'msg-1',
          displayName: 'Entry',
          orderIndex: 0,
          kind: 'entry',
          body: 'Hello',
        },
      ],
      contributions: [],
    })
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.[0]?.role).toBe('system')
  })
})
