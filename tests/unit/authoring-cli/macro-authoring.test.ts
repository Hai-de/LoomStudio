import { describe, expect, it } from 'vitest'
import type { AuthoringResource } from '@loom-studio/shared'
import {
  MACRO_INLINE_MAX_LENGTH,
  MACROS_MANIFEST_PATH,
  projectMacrosAuthoring,
  projectResourceAuthoring,
  restoreMacrosAuthoring,
  restoreResourceAuthoring,
  shouldInlineMacroValue,
} from '@loom-studio/authoring-cli'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

function toByteMap(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([path, text]) => [path, encoder.encode(text)]))
}

describe('macro-authoring codec (macros.yaml + raw macros/*.md)', () => {
  it('inlines short single-line values and extracts multi-line or long values to raw .md without frontmatter', () => {
    const longBody = '---分隔线---\n<style>\n' + '细节描写'.repeat(30) + '\n</style>\n```ts\nconst x = 1\n```'
    const exactBoundary = 'a'.repeat(MACRO_INLINE_MAX_LENGTH)
    const overBoundary = 'b'.repeat(MACRO_INLINE_MAX_LENGTH + 1)

    expect(shouldInlineMacroValue(exactBoundary)).toBe(true)
    expect(shouldInlineMacroValue(overBoundary)).toBe(false)
    expect(shouldInlineMacroValue('line1\nline2')).toBe(false)

    const projected = projectMacrosAuthoring({
      macros: {
        reply_length: '800~1200字',
        exact_80: exactBoundary,
        over_80: overBoundary,
        writing_style: longBody,
      },
      macroDefaultLabels: {
        writing_style: '轻小说日常',
      },
      macroOptions: {
        writing_style: [
          { id: 'short_opt', label: '简短', value: '干脆利落。' },
          { id: 'noir', label: '冷硬侦探', value: '---顶部---\n冷峻、克制、第一人称独白。' },
        ],
      },
    })

    const manifestText = projected.get(MACROS_MANIFEST_PATH)
    expect(manifestText).toBeDefined()
    expect(manifestText).toContain('reply_length: 800~1200字')
    expect(manifestText).toContain('exact_80:')
    expect(manifestText).toContain('./macros/over_80.md')
    expect(manifestText).toContain('./macros/writing_style/default.md')
    expect(manifestText).toContain('label: 轻小说日常')
    expect(projected.get('macros/writing_style/default.md')).toBe(longBody)
    expect(projected.get('macros/writing_style/noir-冷硬侦探.md')).toBe('---顶部---\n冷峻、克制、第一人称独白。')

    const used = new Set<string>()
    const restored = restoreMacrosAuthoring(
      new Map([...projected.entries()].map(([k, v]) => [k, encoder.encode(v)])),
      used,
    )

    expect(restored).toEqual({
      macros: {
        reply_length: '800~1200字',
        exact_80: exactBoundary,
        over_80: overBoundary,
        writing_style: longBody,
      },
      macroDefaultLabels: {
        writing_style: '轻小说日常',
      },
      macroOptions: {
        writing_style: [
          { id: 'short_opt', label: '简短', value: '干脆利落。' },
          { id: 'noir', label: '冷硬侦探', value: '---顶部---\n冷峻、克制、第一人称独白。' },
        ],
      },
    })
    expect([...used].sort()).toEqual([...projected.keys()].sort())
  })

  it('rejects reserved macro names, case-insensitive duplicates, mixed value+file, and unquoted non-string scalars', () => {
    expect(() => restoreMacrosAuthoring(toByteMap({
      'macros.yaml': 'user: "override"\n',
    }), new Set())).toThrow(/reserved/i)

    expect(() => restoreMacrosAuthoring(toByteMap({
      'macros.yaml': 'Style: "a"\nstyle: "b"\n',
    }), new Set())).toThrow(/case-insensitive conflict/i)

    expect(() => restoreMacrosAuthoring(toByteMap({
      'macros.yaml': 'tone:\n  value: "inline"\n  file: ./macros/tone.md\n',
      'macros/tone.md': 'from file',
    }), new Set())).toThrow(/both "value" and "file"/i)

    expect(() => restoreMacrosAuthoring(toByteMap({
      'macros.yaml': 'limit: 1200\n',
    }), new Set())).toThrow(/Quote YAML scalars/i)

    expect(() => restoreMacrosAuthoring(toByteMap({
      'macros.yaml': 'escape:\n  file: ../outside.md\n',
    }), new Set())).toThrow(/Unsafe macro file path/i)
  })

  it('integrates with projectResourceAuthoring/restoreResourceAuthoring and rejects orphan macros/*.md files', () => {
    const resource: AuthoringResource = {
      format: 'loom.resource.authoring',
      schemaVersion: 1,
      id: 'preset-macros-test',
      resourceKind: 'preset',
      rootNode: {
        id: 'root',
        kind: 'module',
        label: 'Macro Preset',
        category: 'preset',
        children: [
          { id: 'entry-1', kind: 'entry', label: 'System', body: 'Use {{writing_style}} and {{reply_length}}.' },
        ],
      },
      macros: {
        reply_length: '500字',
        writing_style: '第一行\n---\n第二行',
      },
      macroDefaultLabels: {
        writing_style: '默认叙事',
      },
      macroOptions: {
        writing_style: [
          { id: 'compact', label: '精简', value: '短句直述。' },
        ],
      },
    }

    const files = projectResourceAuthoring(resource)
    expect(files.has('macros.yaml')).toBe(true)
    expect(files.has('macros/writing_style/default.md')).toBe(true)
    expect(decoder.decode(files.get('resource.yaml')!)).not.toContain('macros:')
    expect(decoder.decode(files.get('resource.yaml')!)).not.toContain('macroDefaultLabels:')

    const restored = restoreResourceAuthoring(files)
    expect(restored).toEqual(resource)

    const withOrphan = new Map(files)
    withOrphan.set('macros/orphan-unused.md', encoder.encode('dead content'))
    expect(() => restoreResourceAuthoring(withOrphan)).toThrow(/Unconsumed authoring file/)
  })
})
