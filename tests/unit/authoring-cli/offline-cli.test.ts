import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isPromptResourceArtifact } from '@loom-studio/application-runtime/artifacts'
import {
  buildPromptResourceFile,
  compilePromptResourceArtifact,
  loadResourceAuthoring,
  unpackPromptResourceArtifact,
  unpackPromptResourceFile,
} from '@loom-studio/authoring-cli'

const cliScript = resolve('packages/authoring-cli/src/cli.ts')
const officialPresetDir = resolve('official/extensions/loom-assistant/authoring/assistant')
const officialLoreDir = resolve('official/extensions/loom-assistant/authoring/knowledge')
const tempRoots: string[] = []

afterEach(async () => {
  while (tempRoots.length) await rm(tempRoots.pop()!, { recursive: true, force: true })
})

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'loom-authoring-cli-'))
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

describe('authoring-cli offline artifact codec', () => {
  it('compiles official Preset and Lore authoring baselines into valid v2 promptResource JSON', async () => {
    const presetResource = await loadResourceAuthoring(officialPresetDir)
    const presetArtifact = compilePromptResourceArtifact(presetResource)
    expect(presetArtifact.format).toBe('loom.promptResource')
    expect(presetArtifact.schemaVersion).toBe(2)
    expect(presetArtifact.resourceKind).toBe('preset')
    expect('loreMounts' in presetArtifact).toBe(false)
    expect('toolMounts' in presetArtifact).toBe(false)
    expect(isPromptResourceArtifact(presetArtifact)).toBe(true)

    const loreResource = await loadResourceAuthoring(officialLoreDir)
    const loreArtifact = compilePromptResourceArtifact(loreResource)
    expect(loreArtifact.format).toBe('loom.promptResource')
    expect(loreArtifact.schemaVersion).toBe(2)
    expect(loreArtifact.resourceKind).toBe('lore')
    expect(isPromptResourceArtifact(loreArtifact)).toBe(true)
  })

  it('supports lossless build -> unpack -> build round-trips for Preset and Lore', async () => {
    const root = await makeTempRoot()
    for (const [label, sourceDir] of [['preset', officialPresetDir], ['lore', officialLoreDir]] as const) {
      const firstOut = join(root, `${label}-1.json`)
      const unpackedDir = join(root, `${label}-unpacked`)
      const secondOut = join(root, `${label}-2.json`)

      const firstBuild = await buildPromptResourceFile(sourceDir, firstOut)
      expect(isPromptResourceArtifact(firstBuild.artifact)).toBe(true)

      const unpacked = await unpackPromptResourceFile(firstOut, unpackedDir, { id: firstBuild.resource.id })
      expect(unpacked.id).toBe(firstBuild.resource.id)
      expect(unpacked.resourceKind).toBe(firstBuild.resource.resourceKind)

      const secondBuild = await buildPromptResourceFile(unpackedDir, secondOut)
      expect(secondBuild.artifact).toEqual(firstBuild.artifact)
      expect(await readFile(secondOut, 'utf8')).toBe(await readFile(firstOut, 'utf8'))
    }
  })

  it('tolerates empty scriptAttachments/textTransformRules arrays but rejects non-empty ones', async () => {
    const loreArtifact = compilePromptResourceArtifact(await loadResourceAuthoring(officialLoreDir))

    const unpackedEmpty = unpackPromptResourceArtifact({
      ...loreArtifact,
      scriptAttachments: [],
      textTransformRules: [],
    })
    expect(unpackedEmpty.id).toBe(loreArtifact.rootNode.id)

    expect(() => unpackPromptResourceArtifact({
      ...loreArtifact,
      scriptAttachments: [{ orderIndex: 0 }],
    })).toThrow(/scriptAttachments/)

    expect(() => unpackPromptResourceArtifact({
      ...loreArtifact,
      textTransformRules: [{ name: 'rule' }],
    })).toThrow(/textTransformRules/)

    expect(() => unpackPromptResourceArtifact({
      ...loreArtifact,
      schemaVersion: 1,
    })).toThrow(/schemaVersion/)
  })
})

describe('loom-author offline CLI commands', () => {
  it('prints usage with --help and exits 0', async () => {
    const result = await runCli('--help')
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('loom-author check')
    expect(result.stdout).toContain('loom-author build')
    expect(result.stdout).toContain('loom-author unpack')
  })

  it('validates official Preset and Lore directories via check', async () => {
    const result = await runCli('check', officialPresetDir, officialLoreDir, '--json')
    expect(result.code).toBe(0)
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ resourceId: 'official.loom-assistant.preset', valid: true, scope: 'offline-structure' })
    expect(lines[1]).toMatchObject({ resourceId: 'official.loom-assistant.knowledge', valid: true, scope: 'offline-structure' })
  })

  it('returns exitCode 2 with structured JSON error on broken authoring directory', async () => {
    const root = await makeTempRoot()
    const brokenDir = join(root, 'broken')
    await mkdir(brokenDir)
    await writeFile(join(brokenDir, 'resource.yaml'), 'not: valid: authoring\n')

    const result = await runCli('check', brokenDir, '--json')
    expect(result.code).toBe(2)
    const errorPayload = JSON.parse(result.stderr.trim())
    expect(errorPayload.error.exitCode).toBe(2)
    expect(errorPayload.error.message).toMatch(/resource\.yaml/i)
  })

  it('runs build -> unpack -> check -> build via CLI and reports omitted mounts', async () => {
    const root = await makeTempRoot()
    const builtJson = join(root, 'dist', 'assistant.json')
    const unpackedDir = join(root, 'unpacked')
    const rebuiltJson = join(root, 'dist', 'assistant-rebuilt.json')

    const buildRes = await runCli('build', officialPresetDir, '--out', builtJson, '--json')
    expect(buildRes.code).toBe(0)
    const buildSummary = JSON.parse(buildRes.stdout.trim())
    expect(buildSummary).toMatchObject({
      resourceId: 'official.loom-assistant.preset',
      resourceKind: 'preset',
      format: 'loom.promptResource',
      schemaVersion: 2,
      omittedMounts: { loreMounts: 1, toolMounts: 3 },
    })

    const unpackRes = await runCli('unpack', builtJson, '--out', unpackedDir, '--id', 'custom.preset.id', '--json')
    expect(unpackRes.code).toBe(0)
    expect(JSON.parse(unpackRes.stdout.trim())).toMatchObject({
      resourceId: 'custom.preset.id',
      resourceKind: 'preset',
    })

    const checkRes = await runCli('check', unpackedDir, '--json')
    expect(checkRes.code).toBe(0)
    expect(JSON.parse(checkRes.stdout.trim())).toMatchObject({
      resourceId: 'custom.preset.id',
      valid: true,
    })

    const rebuildRes = await runCli('build', unpackedDir, '--out', rebuiltJson, '--json')
    expect(rebuildRes.code).toBe(0)
    expect(await readFile(rebuiltJson, 'utf8')).toBe(await readFile(builtJson, 'utf8'))
  })

  it('refuses unpack into a non-empty directory and build without --out with exitCode 2', async () => {
    const root = await makeTempRoot()
    const builtJson = join(root, 'knowledge.json')
    const nonEmptyDir = join(root, 'non-empty')
    await mkdir(nonEmptyDir)
    await writeFile(join(nonEmptyDir, 'keep.txt'), 'occupied\n')

    expect((await runCli('build', officialLoreDir)).code).toBe(2)
    expect((await runCli('build', officialLoreDir, '--out', builtJson)).code).toBe(0)

    const unpackFail = await runCli('unpack', builtJson, '--out', nonEmptyDir, '--json')
    expect(unpackFail.code).toBe(2)
    expect(JSON.parse(unpackFail.stderr.trim()).error.message).toMatch(/empty/i)
  })
})
