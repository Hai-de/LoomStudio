import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuthoringResource } from '@loom-studio/shared'
import {
  EXIT_CODE,
  MAX_KEYWORD_REGEX_LENGTH,
  SyncConflictCliError,
  ValidationCliError,
  inspectAuthoringOffline,
  inspectRunOnline,
  lintAuthoringTarget,
  resolveCliExitCode,
  writeResourceAuthoring,
  type StudioRpcClient,
} from '@loom-studio/authoring-cli'
import { describe, expect, it, onTestFinished } from 'vitest'

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('WP-03 lint, inspect, and structured exit codes', () => {
  it('maps structured errors to deterministic CLI exit codes', () => {
    expect(resolveCliExitCode(new ValidationCliError('bad input'))).toBe(EXIT_CODE.VALIDATION_ERROR)
    expect(resolveCliExitCode(new SyncConflictCliError('stale version'))).toBe(EXIT_CODE.SYNC_CONFLICT)
    expect(resolveCliExitCode(new Error('network timeout'))).toBe(EXIT_CODE.RUNTIME_ERROR)
  })

  it('catches Lore duplicate/shadowed keywords, regex length & backtracking risk, and state.yaml range drift', async () => {
    const dir = makeTempDir('loom-wp03-lint-')
    const loreDir = join(dir, 'authoring', 'lore')
    const lore: AuthoringResource = {
      format: 'loom.resource.authoring',
      schemaVersion: 1,
      id: 'world-lore',
      resourceKind: 'lore',
      rootNode: {
        id: 'world-lore.root',
        kind: 'module',
        label: 'World Lore',
        children: [
          {
            id: 'entry-1',
            kind: 'entry',
            label: 'Dragon Lore',
            body: 'Dragons live in the north.',
            capabilities: { keywords: ['Dragon', 'Wyrm'], matchMode: 'literal' },
          },
          {
            id: 'entry-2',
            kind: 'entry',
            label: 'Dragon Shadow',
            body: 'Another dragon note.',
            capabilities: { keywords: ['dragon', 'Wyrm'], matchMode: 'literal' },
          },
          {
            id: 'entry-3',
            kind: 'entry',
            label: 'Bad Regex',
            body: 'Regex trigger.',
            capabilities: {
              keywords: ['(a+)+$', 'a'.repeat(MAX_KEYWORD_REGEX_LENGTH + 5)],
              matchMode: 'regex',
            },
          },
        ],
      },
    }
    await writeResourceAuthoring(loreDir, lore)

    const statePath = join(dir, 'authoring', 'state.yaml')
    await writeFile(
      statePath,
      [
        'initial:',
        '  hp: 150',
        '  mood: furious',
        'rules:',
        '  hp: int(0..100)',
        '  mood: calm | tense | happy',
        '',
      ].join('\n'),
      'utf8',
    )

    const result = await lintAuthoringTarget(dir)
    expect(result.ok).toBe(false)
    const ruleIds = result.diagnostics.map(d => d.ruleId)
    expect(ruleIds).toContain('lore.keyword-shadowed')
    expect(ruleIds).toContain('lore.keyword-duplicate')
    expect(ruleIds).toContain('lore.regex-backtracking-risk')
    expect(ruleIds).toContain('lore.regex-too-long')
    expect(ruleIds.filter(id => id === 'state.rule-type-or-range-drift')).toHaveLength(2)
  })

  it('flags DA-01 card top-level bundledDependencies/modules and Preset missing anchors/toolMounts', async () => {
    const dir = makeTempDir('loom-wp03-card-lint-')
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({
        manifestVersion: 3,
        kind: 'card',
        id: 'acme.demo-card',
        version: '1.0.0',
        displayName: 'Demo Card',
        engines: { studio: '*' },
        character: { source: 'character.json' },
        bundledDependencies: [{ id: 'acme.sub', version: '1.0.0', path: 'bundled-dependencies/sub.zip' }],
        modules: [{ id: 'ui', runtime: 'client', entry: 'dist/ui.js' }],
        contributes: { agentTools: [] },
        dependencies: [],
      }, null, 2),
      'utf8',
    )

    const presetDir = join(dir, 'authoring', 'preset')
    const preset: AuthoringResource = {
      format: 'loom.resource.authoring',
      schemaVersion: 1,
      id: 'demo-preset',
      resourceKind: 'preset',
      rootNode: {
        id: 'demo-preset.root',
        kind: 'module',
        label: 'Demo Preset',
        children: [
          {
            id: 'demo-preset.sys',
            kind: 'message',
            label: 'System',
            capabilities: { roleHint: 'system' },
            children: [
              {
                id: 'demo-preset.inst',
                kind: 'entry',
                label: 'Instructions',
                body: 'Hello {{User}}, check {{undeclaredMacro}}.',
              },
            ],
          },
        ],
      },
      toolMounts: [
        {
          reference: { kind: 'package', contributionId: 'acme.demo-card/missing_tool' },
          orderIndex: 0,
          defaultEnabled: true,
          content: { targetAnchorId: '@custom.missing' },
        },
        {
          reference: { kind: 'external', packageId: 'acme.unlisted', contributionId: 'acme.unlisted/t', target: 'global' },
          orderIndex: 1,
          defaultEnabled: true,
        },
      ],
    }
    await writeResourceAuthoring(presetDir, preset)

    const result = await lintAuthoringTarget(dir)
    expect(result.ok).toBe(false)
    const ruleIds = new Set(result.diagnostics.map(d => d.ruleId))
    expect(ruleIds.has('card.unsupported-top-level-bundled-deps')).toBe(true)
    expect(ruleIds.has('card.unsupported-top-level-modules')).toBe(true)
    expect(ruleIds.has('preset.macro-reference-unknown')).toBe(true)
    expect(ruleIds.has('preset.anchor-target-missing')).toBe(true)
    expect(ruleIds.has('preset.tool-mount-package-undeclared')).toBe(true)
    expect(ruleIds.has('preset.tool-mount-external-dep-missing')).toBe(true)
  })

  it('produces low-context offline inspect index without dumping raw prose, and aggregates online --run diagnostics', async () => {
    const dir = makeTempDir('loom-wp03-inspect-')
    const loreDir = join(dir, 'authoring', 'lore')
    const secretBody = 'SUPER_LONG_BODY_PROSE_SHOULD_NOT_APPEAR_IN_INSPECT'
    await writeResourceAuthoring(loreDir, {
      format: 'loom.resource.authoring',
      schemaVersion: 1,
      id: 'lore-index',
      resourceKind: 'lore',
      macros: { world_era: 'Third Age' },
      rootNode: {
        id: 'lore-index.root',
        kind: 'module',
        label: 'Lore Index',
        children: [
          {
            id: 'lore-1',
            kind: 'entry',
            label: 'Castle',
            body: secretBody,
            capabilities: { keywords: ['castle'] },
          },
        ],
      },
    })
    await mkdir(join(dir, 'extensions', 'hud-panel'), { recursive: true })
    await mkdir(join(dir, 'scripts'), { recursive: true })
    await writeFile(join(dir, 'scripts', 'hud.loom.js'), '// script\n', 'utf8')

    const offline = await inspectAuthoringOffline(dir)
    expect(JSON.stringify(offline)).not.toContain(secretBody)
    expect(offline.resources).toHaveLength(1)
    expect(offline.resources[0]!.macros).toEqual([{ name: 'world_era', optionCount: 0 }])
    expect(offline.resources[0]!.nextNumericPrefixByDir['.']).toBe('020')
    expect(offline.scripts).toEqual(['scripts/hud.loom.js'])
    expect(offline.subExtensions).toEqual(['hud-panel'])

    const stubClient = {
      endpoint: 'loopback-stub',
      observations: {
        get: async () => ({
          record: { id: 'run-42', kind: 'run', status: 'completed' },
          children: [
            { id: 'build-1', kind: 'build' },
            { id: 'req-1', kind: 'request' },
          ],
        }),
        getBuild: async () => ({
          id: 'build-1',
          status: 'completed',
          build: {
            projection: {
              messages: [{ role: 'system', content: 'HUGE_PROMPT_TEXT', fragmentIds: ['frag-a', 'frag-b'] }],
            },
          },
        }),
        getRequest: async () => ({
          id: 'req-1',
          status: 'completed',
          durationMs: 12,
          modelId: 'fake-echo-m0',
          debug: { scenarioId: 'sc-1', debugRunId: 'dbg-1', stepIndex: 0, simulated: true },
          request: { finishReason: 'stop', response: { message: { content: 'FULL_RESPONSE_TEXT' } } },
        }),
      },
      logs: {
        list: async () => ({
          records: [
            { timestamp: '2026-12-20T00:00:00Z', level: 'info', event: 'provider.invoke.completed', message: 'ok', data: { runId: 'run-42' } },
            { timestamp: '2026-12-20T00:00:01Z', level: 'info', event: 'other', message: 'ignore', data: { runId: 'run-99' } },
          ],
        }),
      },
    } as unknown as StudioRpcClient

    const compact = await inspectRunOnline(stubClient, 'run-42', { full: false })
    expect(JSON.stringify(compact)).not.toContain('HUGE_PROMPT_TEXT')
    expect((compact.logs as unknown[]).length).toBe(1)

    const full = await inspectRunOnline(stubClient, 'run-42', { full: true })
    expect(JSON.stringify(full)).toContain('HUGE_PROMPT_TEXT')
    expect(JSON.stringify(full)).toContain('FULL_RESPONSE_TEXT')
  })
})
