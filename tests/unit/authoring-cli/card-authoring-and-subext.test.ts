import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  buildAndBundleSubExtensions,
  compileCardAuthoringDirectory,
  packCardPackageV3,
  projectPresetComposition,
  projectResourceAuthoring,
  restorePresetComposition,
  restoreResourceAuthoring,
  unpackUnifiedPackageV3File,
  writeCardAuthoringDirectory,
} from '@loom-studio/authoring-cli'
import { assertCardBundleArtifact } from '@loom-studio/application-runtime'
import { unwrapPackageBytes } from '@loom-studio/kernel/platform'
import type { AuthoringNode, AuthoringResource } from '@loom-studio/shared'

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

describe('WP-07 unified card authoring + sub-extension bundling + format noise reduction', () => {
  it('compiles unified card directory, inherits manifest.json metadata, enforces single-string opening, and unpacks cleanly', async () => {
    const dir = await makeTempDir('loom-wp07-card-')
    await mkdir(join(dir, 'authoring', 'card', 'openings'), { recursive: true })
    await mkdir(join(dir, 'authoring', 'rules'), { recursive: true })

    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({
        id: 'com.creator.clocktower',
        version: '1.2.0',
        displayName: 'Clocktower Mystery',
        description: 'A gothic mystery card.',
        author: 'shiyue',
      }),
      'utf8',
    )

    // card.yaml omits id/name/version/description/author to inherit from manifest.json
    await writeFile(
      join(dir, 'authoring', 'card', 'card.yaml'),
      [
        'userName: Detective',
        'tags:',
        '  - mystery',
        '  - gothic',
      ].join('\n'),
      'utf8',
    )

    // Zero-header Markdown openings (single-string contract)
    await writeFile(
      join(dir, 'authoring', 'card', 'openings', '010-rainy-arrival.md'),
      '雨夜的钟楼广场上，雾气弥漫。\n\n[短信] Alice：你到了吗？',
      'utf8',
    )
    await writeFile(
      join(dir, 'authoring', 'card', 'openings', '020-noon-visit.md'),
      '正午的阳光洒在钟楼石阶上。',
      'utf8',
    )

    // Regex rule with external .md replacement template
    await writeFile(
      join(dir, 'authoring', 'rules', '010-sms-bubble.yaml'),
      [
        'id: sms-bubble',
        'pattern: \'^\\[短信\\]\\s*(.+?)：(.+)$\'',
        'flags: gm',
        'replacementFile: 010-sms-bubble.md',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      join(dir, 'authoring', 'rules', '010-sms-bubble.md'),
      '<div class="sms"><strong>$1</strong>: $2</div>',
      'utf8',
    )

    const compiled = await compileCardAuthoringDirectory(dir)
    expect(compiled.id).toBe('com.creator.clocktower')
    expect(compiled.name).toBe('Clocktower Mystery')
    expect(compiled.version).toBe('1.2.0')
    expect(compiled.author).toBe('shiyue')
    expect(compiled.opening.id).toBe('rainy-arrival')
    expect(compiled.opening.content).toContain('[短信] Alice：你到了吗？')
    expect(compiled.opening.alternatives).toHaveLength(1)
    expect(compiled.opening.alternatives?.[0]?.id).toBe('noon-visit')
    expect(compiled.rules).toHaveLength(1)
    expect(compiled.rules[0]?.replacement).toContain('<div class="sms">')

    // Unpack back to a fresh directory and recompile
    const roundTripDir = await makeTempDir('loom-wp07-card-rt-')
    await writeCardAuthoringDirectory(roundTripDir, compiled)
    const recompiled = await compileCardAuthoringDirectory(roundTripDir)
    expect(recompiled.name).toBe(compiled.name)
    expect(recompiled.opening.content).toBe(compiled.opening.content)
    expect(recompiled.opening.alternatives).toHaveLength(1)
    expect(recompiled.rules[0]?.pattern).toBe(compiled.rules[0]?.pattern)

    // Guardrail #1: strictly reject multi-message opening entries/role
    const badDir = await makeTempDir('loom-wp07-bad-opening-')
    await mkdir(join(badDir, 'authoring', 'card'), { recursive: true })
    await writeFile(
      join(badDir, 'authoring', 'card', 'card.yaml'),
      ['name: Bad Card', 'opening:', '  entries:', '    - role: assistant', '      content: hi'].join('\n'),
      'utf8',
    )
    await expect(compileCardAuthoringDirectory(badDir)).rejects.toThrow(/single-string contract/i)
  })

  it('builds and bundles isolated sub-extensions from loom.build.yaml into embedded extensionPackages', async () => {
    const dir = await makeTempDir('loom-wp07-subext-')
    const extDir = join(dir, 'extensions', 'hud-panel')
    await mkdir(join(extDir, 'dist'), { recursive: true })
    await writeFile(
      join(dir, 'loom.build.yaml'),
      [
        'subExtensions:',
        '  - name: hud-panel',
        '    dir: extensions/hud-panel',
        '    distDir: dist',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      join(extDir, 'manifest.json'),
      JSON.stringify({ id: 'com.creator.hud', version: '0.1.0', displayName: 'HUD Panel' }),
      'utf8',
    )
    await writeFile(join(extDir, 'dist', 'index.js'), 'export default function render() { return "HUD" }\n', 'utf8')

    const embedded = await buildAndBundleSubExtensions(dir, { runBuildCommands: false })
    expect(embedded).toHaveLength(1)
    expect(embedded[0]?.packageId).toBe('com.creator.hud')
    expect(embedded[0]?.version).toBe('0.1.0')
    expect(Buffer.from(embedded[0]!.zipBase64, 'base64').byteLength).toBeGreaterThan(20)
  })

  it('projects and restores Lore flat Frontmatter syntax sugar while omitting default values', () => {
    const lore: AuthoringResource = {
      format: 'loom.resource.authoring',
      schemaVersion: 1,
      id: 'lore.flat',
      resourceKind: 'lore',
      rootNode: {
        id: 'lore.flat.root',
        kind: 'module',
        label: 'Flat Lore',
        category: 'lore',
        children: [
          {
            id: 'lore.entry.1',
            kind: 'entry',
            label: 'Clocktower',
            category: 'lore',
            enabled: true,
            body: '钟楼在午夜敲响十三下。',
            capabilities: {
              targetAnchorId: 'lore.world',
              activation: {
                kind: 'keyword',
                keywords: ['钟楼'],
                secondaryKeywords: ['午夜'],
                secondaryLogic: 'and-all',
                matchMode: 'regex',
                caseSensitive: false,
              },
            },
          },
        ],
      },
    }

    const projected = projectResourceAuthoring(lore)
    const mdText = new TextDecoder().decode(projected.get('010-Clocktower.md')!)
    expect(mdText).toContain('anchor: lore.world')
    expect(mdText).toContain('trigger: keyword')
    expect(mdText).toContain('matchMode: regex')
    expect(mdText).not.toContain('enabled: true')
    expect(mdText).not.toContain('caseSensitive: false')
    expect(mdText).not.toContain('capabilities:')

    const restored = restoreResourceAuthoring(projected)
    const entry = restored.rootNode.children?.[0]
    expect(entry?.capabilities?.targetAnchorId).toBe('lore.world')
    expect(entry?.capabilities?.activation).toMatchObject({
      kind: 'keyword',
      keywords: ['钟楼'],
      secondaryKeywords: ['午夜'],
      secondaryLogic: 'and-all',
      matchMode: 'regex',
    })
  })

  it('omits default noise attributes in composition.xml and restores them cleanly', () => {
    const nodes: AuthoringNode[] = [
      {
        id: 'msg.sys',
        kind: 'message',
        label: 'System',
        enabled: true,
        category: 'preset',
        capabilities: { roleHint: 'system' },
        children: [
          {
            id: 'slot.lore',
            kind: 'virtual',
            label: 'Lore Slot',
            enabled: true,
            category: 'preset',
            meta: 'preset.virtual',
            capabilities: { targetAnchorId: 'lore.world' },
          },
        ],
      },
    ]

    const { xml, metadata } = projectPresetComposition(nodes, () => '010-entry.md')
    expect(xml).not.toContain('enabled="true"')
    expect(xml).not.toContain('category="preset"')
    expect(xml).not.toContain('meta="preset.virtual"')

    const restored = restorePresetComposition(xml, metadata, () => {
      throw new Error('not expected')
    })
    expect(restored[0]?.category).toBe('preset')
    expect(restored[0]?.children?.[0]?.meta).toBe('preset.virtual')
    expect(restored[0]?.children?.[0]?.capabilities?.targetAnchorId).toBe('lore.world')
  })

  it('packs and unpacks card authoring/scripts/*.loom.js alongside sub-extensions with optional dependencies', async () => {
    const dir = await makeTempDir('loom-card-scripts-ext-')
    await mkdir(join(dir, 'authoring', 'card', 'openings'), { recursive: true })
    await mkdir(join(dir, 'authoring', 'scripts'), { recursive: true })
    await mkdir(join(dir, 'extensions', 'companion'), { recursive: true })

    await writeFile(
      join(dir, 'authoring', 'card', 'card.yaml'),
      ['id: card.script-ext-demo', 'name: Script & Ext Demo', 'version: 1.0.0'].join('\n'),
      'utf8',
    )
    await writeFile(join(dir, 'authoring', 'card', 'openings', '010-start.md'), 'Hello shrine.', 'utf8')
    const scriptSource = [
      '// ==LoomScript==',
      '// @format 1',
      '// @id demo.hud',
      '// @name Demo HUD',
      '// @version 1.0.0',
      '// @runtime client',
      '// @capability state.read',
      '// @contribution {"kind":"renderer","id":"hud","name":"HUD","surface":"narrative.timeline.tail","scope":"timeline","inputs":[]}',
      '// ==/LoomScript==',
      'export function activate() {}',
      '',
    ].join('\n')
    await writeFile(join(dir, 'authoring', 'scripts', 'demo-hud.loom.js'), scriptSource, 'utf8')

    await writeFile(
      join(dir, 'extensions', 'companion', 'manifest.json'),
      JSON.stringify({
        manifestVersion: 3,
        id: 'demo.companion',
        version: '1.0.0',
        displayName: 'Demo Companion',
        engines: { studio: '*' },
        dependencies: [{ id: 'official.the-world', version: '^0.1.0', target: 'global', optional: true }],
        modules: [{ id: 'client', runtime: 'client', entry: './client.js' }],
      }),
      'utf8',
    )
    await writeFile(join(dir, 'extensions', 'companion', 'client.js'), 'export function activate() {}\n', 'utf8')

    const outZip = join(dir, 'demo.loom.zip')
    const packed = await packCardPackageV3(dir, outZip)
    expect(packed.scriptCount).toBe(1)
    expect(packed.subExtensionCount).toBe(1)

    const unwrapped = await unwrapPackageBytes(await readFile(outZip), {
      maxEntryCount: 100,
      maxEntryBytes: 10 * 1024 * 1024,
      maxBundleBytes: 10 * 1024 * 1024,
      label: 'test',
    })
    const bundle = JSON.parse(new TextDecoder().decode(unwrapped.files.get('character.json')!))
    expect(() => assertCardBundleArtifact(bundle)).not.toThrow()
    expect(bundle.scriptAttachments).toHaveLength(1)
    expect(bundle.scriptAttachments[0].script.fileName).toBe('demo-hud.loom.js')
    expect(bundle.extensionPackages).toHaveLength(1)
    expect(bundle.extensionPackages[0].packageId).toBe('demo.companion')

    const unpackedDir = await makeTempDir('loom-card-scripts-unpacked-')
    await unpackUnifiedPackageV3File(outZip, unpackedDir)
    const unpackedScript = await readFile(join(unpackedDir, 'authoring', 'scripts', 'demo-hud.loom.js'), 'utf8')
    expect(unpackedScript).toBe(scriptSource)
  })
})
