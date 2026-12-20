import { describe, expect, it } from 'vitest'
import { decodeToolResponse } from '../../../packages/application-runtime/src/agents/tool-response-protocol.js'

describe('tool response protocol', () => {
  it('skips content tool scanning when no content tools exist or no <loom_tool marker is present', async () => {
    const content = 'x'.repeat(80_000)
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: content,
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

  it('ignores malformed/unknown <loom_tool> inside <think> after reasoning promotion', async () => {
    const raw = '<think>mentioning <loom_tool name="bogus">unclosed</think>Hello world'
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: raw,
        message: { role: 'assistant', content: raw },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [
        {
          id: 'rule-think',
          version: 1,
          name: 'Think',
          owner: { kind: 'workspace' },
          enabled: true,
          orderIndex: 0,
          matcher: { kind: 'regex', pattern: '<think>([\\s\\S]*?)<\\/think>', flags: 'g' },
          effect: { kind: 'promote-reasoning', contentGroup: 1, visibility: 'collapsed', replay: 'omit' },
          targets: ['agent-session'],
          phases: ['classify'],
          createdAt: '',
          updatedAt: '',
        },
      ],
      byExposedName: new Map(),
      contentTools: [{
        definition: { id: 't/a', name: 'real_tool', input: { kind: 'freeform' } },
        transport: 'content',
      }],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toEqual([])
    expect(decoded.contentScan.text).toBe('Hello world')
    expect(decoded.classified.reasoning[0]?.content).toContain('<loom_tool name="bogus">unclosed')
  })
})
