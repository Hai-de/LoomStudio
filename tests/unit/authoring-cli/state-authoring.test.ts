import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatSimpleStateYaml,
  parseSimpleStateYaml,
} from '@loom-studio/authoring-cli'

const cliScript = resolve('packages/authoring-cli/src/cli.ts')
const tempRoots: string[] = []

afterEach(async () => {
  while (tempRoots.length) await rm(tempRoots.pop()!, { recursive: true, force: true })
})

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'loom-state-cli-'))
  tempRoots.push(dir)
  return dir
}

async function runCli(...args: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', cliScript, ...args])
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const [code] = await once(child, 'close')
  return { code: Number(code), stdout, stderr }
}

const sampleStateYaml = `initial:
  affection: 20
  mood: 警惕
  inventory:
    - 旧怀表
  npcs: {}
rules:
  affection: int(0..100)
  mood: "警惕 | 平静 | 心动"
  inventory: string[]
  npcs.*:
    name: string!
    trust: int(-100..100)
entities:
  types:
    character: entities.characters
  instances:
    character:
      - alice
      - guard_captain
`

describe('state-authoring codec (state.yaml)', () => {
  it('compiles and round-trips initial values, rules, dynamic dictionary wildcards, and entities', () => {
    const compiled = parseSimpleStateYaml(sampleStateYaml, 'state.yaml')
    expect(compiled.timelineStateBindings.length).toBeGreaterThanOrEqual(4)
    expect(compiled.stateTemplates.length).toBeGreaterThanOrEqual(4)
    expect(compiled.entityTypes).toEqual([
      { id: 'character', label: 'character', collectionPath: 'entities.characters' },
    ])
    expect(compiled.entities).toEqual([
      { typeId: 'character', entityId: 'alice' },
      { typeId: 'character', entityId: 'guard_captain' },
    ])

    const formatted = formatSimpleStateYaml(compiled)
    const recompiled = parseSimpleStateYaml(formatted, 'roundtrip.yaml')
    expect(recompiled.timelineStateBindings).toEqual(compiled.timelineStateBindings)
    expect(recompiled.entityTypes).toEqual(compiled.entityTypes)
    expect(recompiled.entities).toEqual(compiled.entities)
  })

  it('rejects unknown top-level keys, rules targeting undeclared variables, and undeclared entity types', () => {
    expect(() => parseSimpleStateYaml('initial:\n  hp: 10\nextra: true\n')).toThrow(/Unsupported top-level key/)
    expect(() => parseSimpleStateYaml('initial:\n  hp: 10\nrules:\n  mp: int(0..100)\n')).toThrow(/not declared in "initial"/)
    expect(() => parseSimpleStateYaml('initial:\n  hp: 10\nentities:\n  instances:\n    npc: [bob]\n')).toThrow(/not declared in entities\.types/)
  })
})

describe('loom-author state CLI commands', () => {
  it('runs state-check -> state-build -> state-unpack -> state-check cleanly', async () => {
    const root = await makeTempRoot()
    const sourceYaml = join(root, 'state.yaml')
    const builtJson = join(root, 'dist', 'state.json')
    const unpackedYaml = join(root, 'unpacked', 'state.yaml')
    await writeFile(sourceYaml, sampleStateYaml, 'utf8')

    const checkRes = await runCli('state-check', sourceYaml, '--json')
    expect(checkRes.code).toBe(0)
    expect(JSON.parse(checkRes.stdout.trim())).toMatchObject({
      valid: true,
      entityTypes: 1,
      entities: 2,
    })

    const buildRes = await runCli('state-build', sourceYaml, '--out', builtJson, '--json')
    expect(buildRes.code).toBe(0)
    const builtPayload = JSON.parse(await readFile(builtJson, 'utf8'))
    expect(Array.isArray(builtPayload.timelineStateBindings)).toBe(true)
    expect(builtPayload.entities).toHaveLength(2)

    const unpackRes = await runCli('state-unpack', builtJson, '--out', unpackedYaml, '--json')
    expect(unpackRes.code).toBe(0)
    expect(JSON.parse(unpackRes.stdout.trim())).toMatchObject({
      entityTypes: 1,
      entities: 2,
    })

    const recheckRes = await runCli('state-check', unpackedYaml, '--json')
    expect(recheckRes.code).toBe(0)

    // Refuses to overwrite an existing state.yaml file.
    const overwriteRes = await runCli('state-unpack', builtJson, '--out', unpackedYaml, '--json')
    expect(overwriteRes.code).toBe(2)
  })

  it('returns exitCode 2 on invalid state.yaml and missing --out', async () => {
    const root = await makeTempRoot()
    const badYaml = join(root, 'bad-state.yaml')
    await writeFile(badYaml, 'initial:\n  hp: 10\nrules:\n  missing: int\n', 'utf8')

    const checkFail = await runCli('state-check', badYaml, '--json')
    expect(checkFail.code).toBe(2)
    expect(JSON.parse(checkFail.stderr.trim()).error.exitCode).toBe(2)

    expect((await runCli('state-build', badYaml)).code).toBe(2)
    expect((await runCli('state-unpack', badYaml)).code).toBe(2)
  })
})
