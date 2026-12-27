import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { ValidationCliError } from './errors.js'

export type InitTemplateName =
  | 'card-minimal'
  | 'card-rpg'
  | 'preset'
  | 'extension-renderer'

export const INIT_TEMPLATES: readonly InitTemplateName[] = [
  'card-minimal',
  'card-rpg',
  'preset',
  'extension-renderer',
] as const

export type InitProjectOptions = {
  template: InitTemplateName
  id?: string
  displayName?: string
  force?: boolean
}

export type InitProjectResult = {
  directory: string
  template: InitTemplateName
  id: string
  displayName: string
  files: string[]
}

function defaultIdForTemplate(template: InitTemplateName): string {
  switch (template) {
    case 'card-minimal': return 'author.my-card'
    case 'card-rpg': return 'author.my-rpg-card'
    case 'preset': return 'author.my-preset'
    case 'extension-renderer': return 'author.my-renderer'
  }
}

function defaultNameForTemplate(template: InitTemplateName): string {
  switch (template) {
    case 'card-minimal': return 'My Character Card'
    case 'card-rpg': return 'My RPG Card'
    case 'preset': return 'My Prompt Preset'
    case 'extension-renderer': return 'My Renderer Extension'
  }
}

function buildTemplateFiles(
  template: InitTemplateName,
  id: string,
  displayName: string,
): Record<string, string> {
  if (template === 'card-minimal' || template === 'card-rpg') {
    const files: Record<string, string> = {
      'manifest.json': JSON.stringify({
        manifestVersion: 3,
        kind: 'card',
        id,
        version: '1.0.0',
        displayName,
        engines: { studio: '*' },
        character: {
          source: 'character.json',
        },
        modules: [],
      }, null, 2) + '\n',
      'authoring/card/card.yaml': [
        `name: ${displayName}`,
        'description: |',
        '  A LoomStudio character card authored via loom-author.',
        'authorNote: Keep responses grounded in Lantern Harbor.',
        'tags:',
        '  - starter',
        '',
      ].join('\n'),
      'authoring/card/openings/010-default.md': [
        'The harbor fog curls around the brass streetlamps as a single message lights up your terminal.',
        '',
      ].join('\n'),
      'authoring/lore/resource.yaml': [
        'format: loom.resource.authoring',
        'schemaVersion: 1',
        `id: ${id}.lore`,
        'resourceKind: lore',
        'rootNode:',
        `  id: ${id}.lore.root`,
        '  kind: module',
        `  label: ${displayName} Worldbook`,
        '  category: lore',
        '  meta: Card Lorebook',
        `  body: Worldbook entries for ${displayName}.`,
        '',
      ].join('\n'),
      'authoring/lore/010-world.md': [
        '---',
        `id: ${id}.lore.world-overview`,
        'category: lore',
        'anchor: "@lore.stable"',
        '---',
        'Lantern Harbor is a mist-shrouded port town powered by clockwork relays.',
        '',
      ].join('\n'),
    }

    if (template === 'card-rpg') {
      files['authoring/lore/020-secret-plot.md'] = [
        '---',
        `id: ${id}.lore.secret-plot`,
        'category: lore',
        'anchor: "@lore.lower"',
        'trigger: keyword',
        'keywords:',
        '  - dockhouse',
        '  - relay',
        '---',
        'When the secret relay is unlocked, the dockhouse ledger reveals the missing captain.',
        '',
      ].join('\n')

      files['authoring/state/state.yaml'] = [
        'initial:',
        '  location: harbor_square',
        '  progress: 0',
        '  flags:',
        '    kv_secret: false',
        'rules:',
        '  location: string',
        '  progress: int(0..100)',
        '  flags:',
        '    kv_secret: boolean',
        '',
      ].join('\n')

      files['authoring/rules/010-status-tag.yaml'] = [
        'id: status-tag-cleanup',
        'name: Clean Status Tag',
        "pattern: '\\[STATUS\\](.*?)\\[/STATUS\\]'",
        'flags: gs',
        "replacement: ''",
        'enabled: true',
        '',
      ].join('\n')

      files['tests/prompt-matrix.yaml'] = [
        `card: ${id}`,
        'preset: official.loom-assistant.preset',
        'cases:',
        '  - name: baseline-locked',
        '    input: Look around the harbor.',
        '    state:',
        '      location: harbor_square',
        '      flags.kv_secret: false',
        '    expectContains:',
        '      - Lantern Harbor',
        '    expectNotContains:',
        '      - missing captain',
        '  - name: dockhouse-unlocked',
        '    input: Check the dockhouse relay.',
        '    state:',
        '      location: dockhouse',
        '      flags.kv_secret: true',
        '    expectContains:',
        '      - missing captain',
        '',
      ].join('\n')

      files['tests/scenarios/01-smoke.yaml'] = [
        'name: rpg-smoke',
        `card: ${id}`,
        'preset: official.loom-assistant.preset',
        'setup:',
        '  autoApproveMutations: true',
        '  initialState:',
        '    location: harbor_square',
        '    flags:',
        '      kv_secret: false',
        'turns:',
        '  - input: Inspect the harbor clockwork.',
        '    fakeSteps:',
        '      - type: text',
        '        text: The brass gears hum softly in the fog.',
        '    expectMessageContains:',
        '      - brass gears',
        '    expectNoErrorLogs: true',
        '',
      ].join('\n')
    }

    return files
  }

  if (template === 'preset') {
    return {
      'resource.yaml': [
        'format: loom.resource.authoring',
        'schemaVersion: 1',
        `id: ${id}`,
        'resourceKind: preset',
        'rootNode:',
        `  id: ${id}.root`,
        '  kind: module',
        `  label: ${displayName}`,
        '  category: preset',
        '  meta: Composition Preset',
        `  body: Prompt structure and default slots for ${displayName}.`,
        '',
      ].join('\n'),
      'composition.xml': [
        '<Preset>',
        `  <Message id="${id}.message-system" name="System Message" meta="message.system" role="system">`,
        '    <Entry src="./010-system.md" />',
        `    <Slot id="${id}.slot-lore-stable" name="@lore.stable" anchor="@lore.stable" />`,
        `    <Slot id="${id}.slot-tools" name="@chat.tools" anchor="@chat.tools" />`,
        '  </Message>',
        `  <Slot id="${id}.slot-session" name="Session History" anchor="@chat.session" />`,
        `  <Message id="${id}.message-user" name="User Input" meta="message.user" role="user">`,
        `    <Slot id="${id}.slot-input" name="@chat.input" anchor="@chat.input" />`,
        '  </Message>',
        '</Preset>',
        '',
      ].join('\n'),
      '010-system.md': [
        '---',
        `id: ${id}.system-core`,
        'category: preset',
        'meta: preset.system',
        '---',
        'You are a focused, grounded narrative partner.',
        '',
      ].join('\n'),
    }
  }

  // extension-renderer
  return {
    'manifest.json': JSON.stringify({
      manifestVersion: 3,
      id,
      version: '1.0.0',
      displayName,
      kind: 'extension',
      engines: { studio: '*' },
      modules: [
        {
          id: 'renderer',
          entry: 'dist/index.js',
          kind: 'renderer',
        },
      ],
    }, null, 2) + '\n',
    'package.json': JSON.stringify({
      name: id.replace(/[^a-z0-9._-]/gi, '-'),
      version: '1.0.0',
      private: true,
      type: 'module',
      scripts: {
        build: 'node -e "console.log(\'ready\')"',
      },
    }, null, 2) + '\n',
    'src/index.ts': [
      'export function renderMessage(text: string): string {',
      '  return text',
      '}',
      '',
    ].join('\n'),
    'dist/index.js': [
      'export function renderMessage(text) {',
      '  return text;',
      '}',
      '',
    ].join('\n'),
  }
}

export async function initAuthoringProject(
  targetDir: string,
  options: InitProjectOptions,
): Promise<InitProjectResult> {
  if (!INIT_TEMPLATES.includes(options.template)) {
    throw new ValidationCliError(
      `Unsupported template "${options.template}". Choose one of: ${INIT_TEMPLATES.join(', ')}`,
      'init.invalid_template',
    )
  }

  const resolvedDir = resolve(targetDir)
  try {
    const existing = await readdir(resolvedDir)
    if (existing.length > 0 && !options.force) {
      throw new ValidationCliError(
        `Target directory is not empty: ${resolvedDir} (pass --force to overwrite)`,
        'init.non_empty_directory',
      )
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const id = options.id?.trim() || defaultIdForTemplate(options.template)
  const displayName = options.displayName?.trim() || defaultNameForTemplate(options.template)
  const fileMap = buildTemplateFiles(options.template, id, displayName)
  const written: string[] = []

  await mkdir(resolvedDir, { recursive: true })
  for (const [relPath, content] of Object.entries(fileMap)) {
    const absPath = join(resolvedDir, relPath)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, content, 'utf8')
    written.push(relPath)
  }

  return {
    directory: resolvedDir,
    template: options.template,
    id,
    displayName,
    files: written.sort(),
  }
}
