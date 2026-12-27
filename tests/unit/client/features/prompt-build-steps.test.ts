import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'
import { buildPromptBuildSteps } from '../../../../apps/studio-client/src/features/prompt-build/model/build-prompt-build-steps.js'
import { describe, expect, it } from 'vitest'

describe('prompt build steps model', () => {
  it('derives lore activation counts from trace sources outside widget code', () => {
    const steps = buildPromptBuildSteps({
      input: 'rain at the counter',
      nodes: [],
      promptBuildTrace: {
        observation: {
          sources: [
            { id: 'always', title: 'Always', nodeKind: 'entry', resourceId: 'lore-1', active: true },
            { id: 'rain', title: 'Rain', nodeKind: 'entry', activationKind: 'keyword', active: true },
            { id: 'manual', title: 'Manual', nodeKind: 'entry', activationKind: 'condition', active: false, reason: 'conditions not matched' },
          ],
        },
      },
    }, createTranslator('en-US'))

    const activationStep = steps.find(step => step.title === '2. Activation Pass')

    expect(activationStep?.rows.find(row => row.label === 'Lore')?.value).toBe('2 active / 1 inactive')
    expect(activationStep?.rows.find(row => row.label === 'Active Entries')?.value).toBe('Always, Rain')
  })

  it('summarizes runtime facts and inactive activation reasons from trace sources', () => {
    const steps = buildPromptBuildSteps({
      input: 'finalize',
      nodes: [],
      activationFacts: {
        'agent.mode': 'finalize',
        tags: ['scene:combat'],
      },
      promptBuildTrace: {
        sources: [
          {
            id: 'setting.draft',
            path: '/Lore/Draft',
            nodeKind: 'entry',
            resourceId: 'lore-1',
            active: false,
            reason: 'activation: conditions not matched',
          },
        ],
      },
    }, createTranslator('en-US'))

    const activationStep = steps.find(step => step.title === '2. Activation Pass')

    expect(activationStep?.rows.find(row => row.label === 'Runtime Facts')?.value).toBe('agent.mode = finalize, tags = scene:combat')
    expect(activationStep?.rows.find(row => row.label === 'Inactive Reasons')?.value).toBe('/Lore/Draft: activation: conditions not matched')
  })

  it('surfaces real core trace status and trace row count in the final payload step', () => {
    const steps = buildPromptBuildSteps({
      input: 'hello',
      nodes: [],
      promptBuildTrace: {
        status: 'ok',
        sources: [
          { id: 's1', nodeKind: 'entry', resourceId: 'lore-1', active: true },
          { id: 's2', nodeKind: 'virtual', active: true },
        ],
      },
    }, createTranslator('en-US'))

    const finalStep = steps.find(step => step.title === '4. Final Payload')

    expect(finalStep?.rows.find(row => row.label === 'Core status')?.value).toBe('ok')
    expect(finalStep?.rows.find(row => row.label === 'Trace rows')?.value).toBe('2')
  })
})
