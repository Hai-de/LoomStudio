import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  parseOfflinePreviewCasesYaml,
  previewAuthoringOffline,
  runOfflinePreviewCases,
  writeResourceAuthoring,
} from '@loom-studio/authoring-cli'
import type { AuthoringResource } from '@loom-studio/shared'

async function createTempProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'loom-wp05-offline-'))
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const preset: AuthoringResource = {
    format: 'loom.resource.authoring',
    schemaVersion: 1,
    id: 'preset.rpg',
    resourceKind: 'preset',
    macros: {
      worldName: '灰雾城',
    },
    rootNode: {
      id: 'preset.rpg.root',
      kind: 'module',
      label: 'RPG Preset',
      category: 'preset',
      children: [
        {
          id: 'preset.rpg.sys',
          kind: 'message',
          label: 'System',
          category: 'preset',
          capabilities: { roleHint: 'system' },
          children: [
            {
              id: 'preset.rpg.intro',
              kind: 'entry',
              label: 'Intro',
              category: 'preset',
              body: '欢迎来到 {{worldName}}，当前地点：{{timeline.location}}。',
            },
            {
              id: 'preset.rpg.lore-slot',
              kind: 'virtual',
              label: 'Lore Slot',
              category: 'preset',
              capabilities: { targetAnchorId: 'lore.world' },
            },
          ],
        },
      ],
    },
  }

  const lore: AuthoringResource = {
    format: 'loom.resource.authoring',
    schemaVersion: 1,
    id: 'lore.world',
    resourceKind: 'lore',
    rootNode: {
      id: 'lore.world.root',
      kind: 'module',
      label: 'World Lore',
      category: 'lore',
      children: [
        {
          id: 'lore.entry.clocktower',
          kind: 'entry',
          label: 'Clocktower Lore',
          category: 'lore',
          body: '钟楼在午夜会响起十三声钟鸣。',
          capabilities: {
            targetAnchorId: 'lore.world',
            activation: {
              kind: 'keyword',
              keywords: ['钟楼', 'clocktower'],
            },
          },
        },
        {
          id: 'lore.entry.secret-boss',
          kind: 'entry',
          label: 'Secret Boss Gate',
          category: 'lore',
          body: '暗门后的隐藏Boss已经苏醒！',
          capabilities: {
            targetAnchorId: 'lore.world',
            activation: {
              kind: 'condition',
              conditions: [
                { fact: 'location', equals: 'clocktower' },
                { fact: 'progress', gte: 2 },
              ],
            },
          },
        },
      ],
    },
  }

  await mkdir(join(dir, 'authoring', 'presets', 'main'), { recursive: true })
  await mkdir(join(dir, 'authoring', 'lore', 'world'), { recursive: true })
  await writeResourceAuthoring(join(dir, 'authoring', 'presets', 'main'), preset)
  await writeResourceAuthoring(join(dir, 'authoring', 'lore', 'world'), lore)
  await writeFile(
    join(dir, 'authoring', 'state.yaml'),
    [
      'initial:',
      '  location: tavern',
      '  progress: 1',
      'rules:',
      '  location: tavern | clocktower',
      '  progress: int(0..10)',
    ].join('\n'),
    'utf8',
  )

  return dir
}

describe('WP-05 zero-duplication offline preview via @loom-studio/application-runtime/prompt-engine', () => {
  it('evaluates keyword & condition activations and renders macros without running Studio', async () => {
    const projectDir = await createTempProject()

    const baseline = await previewAuthoringOffline(projectDir, {
      input: '先在酒馆喝一杯',
    })
    expect(baseline.mode).toBe('offline')
    expect(baseline.messages).toHaveLength(1)
    expect(baseline.messages[0]?.content).toContain('欢迎来到 灰雾城')
    expect(baseline.messages[0]?.content).toContain('当前地点：tavern')
    expect(baseline.messages[0]?.content).not.toContain('十三声钟鸣')
    expect(baseline.messages[0]?.content).not.toContain('隐藏Boss')

    const keywordHit = await previewAuthoringOffline(projectDir, {
      input: '我们去看看钟楼吧',
    })
    expect(keywordHit.messages[0]?.content).toContain('十三声钟鸣')
    expect(keywordHit.activations.find(a => a.id === 'lore.entry.clocktower')?.active).toBe(true)
    expect(keywordHit.activations.find(a => a.id === 'lore.entry.secret-boss')?.active).toBe(false)

    const conditionHit = await previewAuthoringOffline(projectDir, {
      input: '推开暗门',
      state: { location: 'clocktower', progress: 2 },
    })
    expect(conditionHit.messages[0]?.content).toContain('当前地点：clocktower')
    expect(conditionHit.messages[0]?.content).toContain('隐藏Boss已经苏醒')
    expect(conditionHit.activations.find(a => a.id === 'lore.entry.secret-boss')?.active).toBe(true)
  })

  it('runs batch YAML cases with activation and token assertions', async () => {
    const projectDir = await createTempProject()
    const cases = parseOfflinePreviewCasesYaml(
      [
        'cases:',
        '  - name: tavern-idle',
        '    input: "点一杯麦酒"',
        '    expectContains:',
        '      - "灰雾城"',
        '    expectNotActivated:',
        '      - "lore.entry.clocktower"',
        '      - "lore.entry.secret-boss"',
        '    expectTokenUnder: 500',
        '  - name: clocktower-unlocked',
        '    input: "抬头望向钟楼"',
        '    state:',
        '      location: clocktower',
        '      progress: 3',
        '    expectActivated:',
        '      - "lore.entry.clocktower"',
        '      - "lore.entry.secret-boss"',
        '    expectContains:',
        '      - "十三声钟鸣"',
        '      - "隐藏Boss已经苏醒"',
      ].join('\n'),
    )

    const batch = await runOfflinePreviewCases(projectDir, cases)
    expect(batch.ok).toBe(true)
    expect(batch.totalCases).toBe(2)
    expect(batch.passedCases).toBe(2)
    expect(batch.failedCases).toBe(0)
  })
})
