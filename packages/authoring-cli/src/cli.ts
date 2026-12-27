#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { lstat, readFile, mkdir, writeFile, rename } from 'node:fs/promises'
import { watch } from 'node:fs'
import { resolve, join } from 'node:path'
import { authoringStateSchema, type AuthoringState, type AuthoringResource } from '@loom-studio/shared'
import { loadResourceAuthoring, writeResourceAuthoring } from './resource-authoring.js'
import { buildPromptResourceFile, unpackPromptResourceFile } from './artifact-codec.js'
import {
  isCardProjectDirectory,
  isUnifiedPackageCarrierBytes,
  packCardPackageV3,
  packPromptResourcePackageV3,
  unpackUnifiedPackageV3File,
} from './package-v3.js'
import {
  buildSimpleStateFile,
  checkSimpleStateFile,
  unpackSimpleStateFile,
} from './state-authoring.js'
import {
  AuthoringCliError,
  EXIT_CODE,
  ValidationCliError,
  formatCliError,
  resolveCliExitCode,
} from './errors.js'
import { connectStudioClient, validateLoopbackEndpoint } from './studio-client.js'
import { lintAuthoringTarget } from './lint.js'
import { inspectAuthoringOffline, inspectRunOnline } from './inspect.js'
import {
  createStudioPromptMatrixBackend,
  loadPromptMatrixFile,
  runPromptMatrix,
} from './prompt-matrix.js'
import {
  loadOfflinePreviewCasesFile,
  previewAuthoringOffline,
  runOfflinePreviewCases,
} from './preview-offline.js'
import {
  buildChaosScenario,
  createStudioScenarioBackend,
  loadScenarioFile,
  runScenario,
} from './scenario-runner.js'
import { runDebugControl, type DebugControlAction } from './debug-control.js'
import {
  createStudioDevLoopBackend,
  pushDevTarget,
  readDevTarget,
  watchDevLoop,
} from './dev-loop.js'
import { INIT_TEMPLATES, initAuthoringProject, type InitTemplateName } from './init.js'
import { packExtensionDirectory } from './ext-pack.js'
import { createStudioCardImportBackend, importCardTarget } from './card-import.js'
import {
  formatCliErrorOutput,
  formatCliOutput,
  resolveOutputMode,
  shouldUseColor,
} from './format-output.js'

type Snapshot = { resource: AuthoringResource; version: number; digest: string }

const USAGE = [
  'Usage:',
  '  loom-author init [directory] --template <card-minimal|card-rpg|preset|extension-renderer> [--id <id>] [--display-name <name>] [--force] [--json]',
  '  loom-author ext pack <directory> --out <file.zip> [--json]',
  '  loom-author lint <target...> [--strict] [--json]',
  '  loom-author inspect [target] [--run <runId>] [--endpoint <url>] [--full] [--json]',
  '  loom-author preview --matrix <file.yaml> --endpoint <url> [--keep] [--json]',
  '  loom-author preview --offline [target] [--cases <file.yaml>] [--input <text>] [--json]',
  '  loom-author test <scenario.yaml...> --endpoint <url> [--keep] [--chaos --preset <id> [--card <id>]] [--json]',
  '  loom-author debug <status|pause|step|resume|abort|list> [debugRunId] --endpoint <url> [--reason <text>] [--json]',
  '  loom-author logs [--run <runId>] [--package <packageId>] [--level <level>] [--limit <n>] --endpoint <url> [--json]',
  '  loom-author check <directory...> [--json]',
  '  loom-author build <directory> --out <file.json> [--json]',
  '  loom-author pack <directory> --out <file.zip|file.png> [--id <packageId>] [--version <semver>] [--display-name <name>] [--cover <cover.png>] [--json]',
  '  loom-author import <directory|file.zip|file.png> --endpoint <url> [--bind-dev] [--as-copy] [--id <packageId>] [--version <semver>] [--display-name <name>] [--cover <cover.png>] [--json]',
  '  loom-author unpack <file.json|file.zip|file.png> --out <directory> [--id <resourceId>] [--resource <contributionId>] [--json]',
  '  loom-author state-check <state.yaml...> [--json]',
  '  loom-author state-build <state.yaml> --out <file.json> [--json]',
  '  loom-author state-unpack <compiled.json> --out <state.yaml> [--json]',
  '  loom-author dev [directory] [--endpoint <url>] [--bind-card <devCardId>] [--bind-extension <pkgId>] [--module <id>] [--json]',
  '  loom-author push --dev [directory] [--endpoint <url>] [--bind-card <devCardId>] [--bind-extension <pkgId>] [--module <id>] [--json]',
  '  loom-author export <directory> --resource <ID> --endpoint <url> [--json]',
  '  loom-author diff <directory...> [--endpoint <url>] [--json]',
  '  loom-author apply <directory...> [--endpoint <url>] [--create] [--json]',
  '  loom-author watch <directory...> [--endpoint <url>] [--json]',
  '',
  'Global options:',
  '  --token <token>   Developer Bridge token (or set LOOM_DEV_TOKEN env var)',
  '  --json            Force machine-readable JSON output (default when stdout is not a TTY)',
  '  --human           Force human-readable terminal output (default in interactive terminals)',
].join('\n')

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    endpoint: { type: 'string' },
    token: { type: 'string' },
    resource: { type: 'string' },
    out: { type: 'string', short: 'o' },
    id: { type: 'string' },
    version: { type: 'string' },
    'display-name': { type: 'string' },
    cover: { type: 'string' },
    create: { type: 'boolean' },
    strict: { type: 'boolean' },
    run: { type: 'string' },
    package: { type: 'string' },
    level: { type: 'string' },
    limit: { type: 'string' },
    matrix: { type: 'string' },
    offline: { type: 'boolean' },
    cases: { type: 'string' },
    input: { type: 'string' },
    keep: { type: 'boolean' },
    chaos: { type: 'boolean' },
    preset: { type: 'string' },
    card: { type: 'string' },
    reason: { type: 'string' },
    dev: { type: 'boolean' },
    'bind-dev': { type: 'boolean' },
    'as-copy': { type: 'boolean' },
    'bind-card': { type: 'string' },
    'bind-extension': { type: 'string' },
    module: { type: 'string', multiple: true },
    template: { type: 'string', short: 't' },
    force: { type: 'boolean' },
    full: { type: 'boolean' },
    json: { type: 'boolean' },
    human: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})

const [command, ...paths] = positionals
const outputMode = resolveOutputMode({ json: values.json, human: values.human }, Boolean(process.stdout.isTTY))
const stdoutColor = shouldUseColor(Boolean(process.stdout.isTTY))
const stderrColor = shouldUseColor(Boolean(process.stderr.isTTY))
const output = (value: unknown) => {
  const rendered = formatCliOutput(value, outputMode, { command, color: stdoutColor })
  process.stdout.write(`${rendered}\n`)
}

function report(error: unknown) {
  const formatted = formatCliError(error)
  const errorMode = values.json ? 'json' : outputMode
  process.stderr.write(`${formatCliErrorOutput(formatted, errorMode, stderrColor)}\n`)
}

const statePath = (directory: string) => join(directory, '.loom', 'authoring-state.json')
async function readState(directory: string): Promise<AuthoringState | undefined> {
  try { return authoringStateSchema.parse(JSON.parse(await readFile(statePath(directory), 'utf8'))) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
}
async function saveState(directory: string, endpoint: string, snapshot: Snapshot) {
  const filename = statePath(directory)
  await mkdir(join(directory, '.loom'), { recursive: true })
  const state: AuthoringState = { schemaVersion: 1, endpoint, resources: [{ directory: '.', resourceId: snapshot.resource.id, version: snapshot.version, digest: snapshot.digest }] }
  await writeFile(`${filename}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  await rename(`${filename}.tmp`, filename)
}

const SUPPORTED_COMMANDS = new Set([
  'lint',
  'inspect',
  'preview',
  'test',
  'debug',
  'logs',
  'check',
  'build',
  'pack',
  'import',
  'unpack',
  'state-check',
  'state-build',
  'state-unpack',
  'export',
  'diff',
  'apply',
  'watch',
  'dev',
  'push',
  'init',
  'ext',
])

async function main() {
  if (values.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  if (!command || !SUPPORTED_COMMANDS.has(command)) {
    throw new ValidationCliError(USAGE, 'cli.invalid_command')
  }

  if (command === 'init') {
    const template = (values.template ?? 'card-minimal') as InitTemplateName
    if (!INIT_TEMPLATES.includes(template)) {
      throw new ValidationCliError(`Invalid --template ${template}. Allowed: ${INIT_TEMPLATES.join(', ')}`, 'cli.invalid_template')
    }
    const targetDir = resolve(paths[0] ?? '.')
    output(await initAuthoringProject(targetDir, {
      template,
      id: values.id,
      displayName: values['display-name'],
      force: values.force,
    }))
    return
  }

  if (command === 'ext') {
    const [subcommand, sourceDir] = paths
    if (subcommand !== 'pack' || !sourceDir || !values.out) {
      throw new ValidationCliError('ext pack requires <directory> and --out <file.zip>', 'cli.invalid_args')
    }
    output(await packExtensionDirectory(resolve(sourceDir), resolve(values.out)))
    return
  }

  if (command === 'import') {
    if (paths.length !== 1) {
      throw new ValidationCliError('import requires one card directory or .zip/.png file and --endpoint <url>', 'cli.invalid_args')
    }
    const target = resolve(paths[0]!)
    const existing = await readDevTarget(target).catch(() => undefined)
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? existing?.endpoint ?? '')
    let coverPng: Uint8Array | undefined
    if (values.cover) {
      const coverPath = resolve(values.cover)
      const info = await lstat(coverPath)
      if (info.isSymbolicLink() || !info.isFile()) throw new ValidationCliError(`Cover image must be an ordinary PNG file: ${coverPath}`, 'cli.invalid_cover')
      coverPng = await readFile(coverPath)
    }
    const token = values.token ?? process.env.LOOM_DEV_TOKEN ?? existing?.token
    const client = await connectStudioClient(endpoint, { token })
    const backend = createStudioCardImportBackend(client)
    const replaceCardId = existing?.targetKind === 'card' && existing.devCardId && existing.endpoint === endpoint
      ? existing.devCardId
      : undefined
    output(await importCardTarget(backend, target, {
      id: values.id,
      version: values.version,
      displayName: values['display-name'],
      coverPng,
      bindDev: values['bind-dev'],
      asCopy: values['as-copy'],
      replaceCardId,
      token,
    }))
    return
  }

  if (command === 'lint') {
    const targets = paths.length > 0 ? paths : ['.']
    const results = []
    let allOk = true
    for (const target of targets) {
      const result = await lintAuthoringTarget(target, { strict: values.strict })
      results.push(result)
      if (!result.ok) allOk = false
    }
    output(results.length === 1 ? results[0] : { ok: allOk, results })
    if (!allOk) {
      process.exitCode = EXIT_CODE.VALIDATION_ERROR
    }
    return
  }

  if (command === 'inspect') {
    if (values.run) {
      const boundState = paths[0] ? await readState(resolve(paths[0])) : undefined
      const endpoint = validateLoopbackEndpoint(values.endpoint ?? boundState?.endpoint ?? '')
      const client = await connectStudioClient(endpoint, { token: values.token })
      output(await inspectRunOnline(client, values.run, { full: values.full }))
      return
    }
    const target = paths[0] ?? '.'
    output(await inspectAuthoringOffline(target))
    return
  }

  if (command === 'preview') {
    if (values.offline) {
      const target = paths[0] ?? '.'
      if (values.cases) {
        const cases = await loadOfflinePreviewCasesFile(resolve(values.cases))
        const result = await runOfflinePreviewCases(target, cases)
        output(result)
        if (!result.ok) {
          process.exitCode = EXIT_CODE.VALIDATION_ERROR
        }
        return
      }
      output(await previewAuthoringOffline(target, { input: values.input }))
      return
    }
    if (!values.matrix) {
      throw new ValidationCliError('preview requires either --matrix <file.yaml> or --offline', 'cli.missing_preview_mode')
    }
    const matrixPath = resolve(values.matrix)
    const boundState = paths[0] ? await readState(resolve(paths[0])) : undefined
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? boundState?.endpoint ?? '')
    const client = await connectStudioClient(endpoint, { token: values.token })
    const spec = await loadPromptMatrixFile(matrixPath)
    const result = await runPromptMatrix(createStudioPromptMatrixBackend(client), spec, { keep: values.keep })
    output(result)
    if (!result.ok) {
      process.exitCode = EXIT_CODE.VALIDATION_ERROR
    }
    return
  }

  if (command === 'test') {
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? '')
    const client = await connectStudioClient(endpoint, { token: values.token })
    const backend = createStudioScenarioBackend(client)
    const results = []
    let allOk = true

    if (values.chaos) {
      if (!values.preset) {
        throw new ValidationCliError('test --chaos requires --preset <agentPresetId>', 'cli.missing_preset')
      }
      const chaosSpec = buildChaosScenario({ preset: values.preset, card: values.card })
      const res = await runScenario(backend, chaosSpec, { keep: values.keep, endpoint })
      results.push(res)
      if (!res.ok) allOk = false
    } else {
      if (paths.length === 0) {
        throw new ValidationCliError('test requires at least one scenario YAML file (or --chaos --preset <id>)', 'cli.missing_scenarios')
      }
      for (const file of paths) {
        const spec = await loadScenarioFile(resolve(file))
        const res = await runScenario(backend, spec, { keep: values.keep, endpoint })
        results.push(res)
        if (!res.ok) allOk = false
      }
    }
    output(results.length === 1 ? results[0] : { ok: allOk, results })
    if (!allOk) {
      process.exitCode = EXIT_CODE.VALIDATION_ERROR
    }
    return
  }

  if (command === 'debug') {
    const [action, debugRunId] = paths
    const validActions = new Set<DebugControlAction>(['status', 'pause', 'step', 'resume', 'abort', 'list'])
    if (!action || !validActions.has(action as DebugControlAction)) {
      throw new ValidationCliError('debug requires action: status | pause | step | resume | abort | list', 'cli.invalid_debug_action')
    }
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? '')
    const client = await connectStudioClient(endpoint, { token: values.token })
    output(await runDebugControl(client, action as DebugControlAction, debugRunId, { reason: values.reason }))
    return
  }

  if (command === 'logs') {
    const boundState = paths[0] ? await readState(resolve(paths[0])) : undefined
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? boundState?.endpoint ?? '')
    const client = await connectStudioClient(endpoint, { token: values.token })
    const limit = values.limit ? Number(values.limit) : 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new ValidationCliError('--limit must be an integer between 1 and 500', 'cli.invalid_limit')
    }
    const query: Record<string, unknown> = { limit }
    if (values.level) query.level = values.level
    if (values.package) query.packageId = values.package
    const raw = await client.logs.list(query) as { records?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
    const records = Array.isArray(raw) ? raw : (raw?.records ?? [])
    const filtered = values.run
      ? records.filter(entry => {
          const data = (entry.data ?? {}) as Record<string, unknown>
          return data.runId === values.run || entry.correlationId === values.run
        })
      : records
    output({
      endpoint,
      count: filtered.length,
      records: filtered,
    })
    return
  }

  if (command === 'dev' || command === 'push') {
    if (command === 'push' && !values.dev) {
      throw new ValidationCliError('push requires --dev to target an explicitly bound dev target (never overwrites formal cards)', 'cli.missing_dev_flag')
    }
    const targetDir = resolve(paths[0] ?? '.')
    const existing = await readDevTarget(targetDir)
    const endpoint = validateLoopbackEndpoint(values.endpoint ?? existing?.endpoint ?? '')
    const token = values.token ?? process.env.LOOM_DEV_TOKEN ?? existing?.token
    const client = await connectStudioClient(endpoint, { token })
    const backend = createStudioDevLoopBackend(client)
    const devOptions = {
      bindCard: values['bind-card'],
      bindExtension: values['bind-extension'],
      moduleIds: values.module,
    }
    if (command === 'push') {
      const result = await pushDevTarget(backend, targetDir, devOptions)
      output(result)
      if (result.requiresRestartOrRediscover) {
        process.exitCode = EXIT_CODE.SYNC_CONFLICT
      }
      return
    }
    const handle = await watchDevLoop(backend, targetDir, {
      ...devOptions,
      onPush: result => output(result),
      onError: error => report(error),
    })
    process.once('SIGINT', handle.close)
    process.once('SIGTERM', handle.close)
    return
  }

  if (!paths.length) {
    throw new ValidationCliError(USAGE, 'cli.missing_paths')
  }

  if (command === 'state-check') {
    for (const file of paths) {
      const resolved = resolve(file)
      const compiled = await checkSimpleStateFile(resolved)
      output({
        file: resolved,
        valid: true,
        variables: compiled.timelineStateBindings.length,
        entityTypes: compiled.entityTypes?.length ?? 0,
        entities: compiled.entities?.length ?? 0,
      })
    }
    return
  }
  if (command === 'state-build') {
    if (paths.length !== 1 || !values.out) throw new ValidationCliError('state-build requires one state.yaml file and --out <file.json>', 'cli.invalid_args')
    const inputFile = resolve(paths[0]!)
    const outputFile = resolve(values.out)
    const compiled = await buildSimpleStateFile(inputFile, outputFile)
    output({
      input: inputFile,
      out: outputFile,
      variables: compiled.timelineStateBindings.length,
      entityTypes: compiled.entityTypes?.length ?? 0,
      entities: compiled.entities?.length ?? 0,
    })
    return
  }
  if (command === 'state-unpack') {
    if (paths.length !== 1 || !values.out) throw new ValidationCliError('state-unpack requires one compiled state JSON file and --out <state.yaml>', 'cli.invalid_args')
    const inputFile = resolve(paths[0]!)
    const outputFile = resolve(values.out)
    const summary = await unpackSimpleStateFile(inputFile, outputFile)
    output({
      input: inputFile,
      out: outputFile,
      ...summary,
    })
    return
  }
  if (command === 'build') {
    if (paths.length !== 1 || !values.out) throw new ValidationCliError('build requires one source directory and --out <file.json>', 'cli.invalid_args')
    const sourceDirectory = resolve(paths[0]!)
    const outputFile = resolve(values.out)
    const { resource, artifact, omittedMounts } = await buildPromptResourceFile(sourceDirectory, outputFile)
    output({
      directory: sourceDirectory,
      out: outputFile,
      resourceId: resource.id,
      resourceKind: artifact.resourceKind,
      format: artifact.format,
      schemaVersion: artifact.schemaVersion,
      ...(omittedMounts ? { omittedMounts } : {}),
    })
    return
  }
  if (command === 'pack') {
    if (paths.length !== 1 || !values.out) throw new ValidationCliError('pack requires one source directory and --out <file.zip|file.png>', 'cli.invalid_args')
    const sourceDirectory = resolve(paths[0]!)
    const outputFile = resolve(values.out)
    let coverPng: Uint8Array | undefined
    if (values.cover) {
      const coverPath = resolve(values.cover)
      const info = await lstat(coverPath)
      if (info.isSymbolicLink() || !info.isFile()) throw new ValidationCliError(`Cover image must be an ordinary PNG file: ${coverPath}`, 'cli.invalid_cover')
      coverPng = await readFile(coverPath)
    } else if (outputFile.toLowerCase().endsWith('.png')) {
      throw new ValidationCliError('Packing a .png carrier requires --cover <cover.png>', 'cli.missing_cover')
    }
    if (await isCardProjectDirectory(sourceDirectory)) {
      const result = await packCardPackageV3(sourceDirectory, outputFile, {
        id: values.id,
        version: values.version,
        displayName: values['display-name'],
        coverPng,
      })
      output({
        directory: sourceDirectory,
        out: outputFile,
        packageId: result.packageId,
        version: result.version,
        displayName: result.displayName,
        kind: result.kind,
        carrier: result.carrier,
        artifactId: result.artifactId,
        contextAssetCount: result.contextAssetCount,
        stateVariableCount: result.stateVariableCount,
        ruleCount: result.ruleCount,
        scriptCount: result.scriptCount,
        subExtensionCount: result.subExtensionCount,
      })
      return
    }
    const result = await packPromptResourcePackageV3(sourceDirectory, outputFile, {
      id: values.id,
      version: values.version,
      displayName: values['display-name'],
      coverPng,
    })
    output({
      directory: sourceDirectory,
      out: outputFile,
      packageId: result.packageId,
      version: result.version,
      kind: result.kind,
      carrier: result.carrier,
      contributionId: result.contributionId,
      resourceKind: result.artifact.resourceKind,
      ...(result.omittedMounts ? { omittedMounts: result.omittedMounts } : {}),
    })
    return
  }
  if (command === 'unpack') {
    if (paths.length !== 1 || !values.out) throw new ValidationCliError('unpack requires one JSON/ZIP/PNG file and --out <directory>', 'cli.invalid_args')
    const inputFile = resolve(paths[0]!)
    const outputDirectory = resolve(values.out)
    const info = await lstat(inputFile)
    if (info.isSymbolicLink() || !info.isFile()) throw new ValidationCliError(`Unpack input must be an ordinary file: ${inputFile}`, 'cli.invalid_input')
    const probe = await readFile(inputFile)
    if (isUnifiedPackageCarrierBytes(probe)) {
      const result = await unpackUnifiedPackageV3File(inputFile, outputDirectory, {
        id: values.id,
        resourceContributionId: values.resource,
      })
      output({
        input: inputFile,
        out: outputDirectory,
        packageId: result.packageId,
        version: result.version,
        kind: result.kind,
        carrier: result.carrier,
        ...(result.contributionId ? { contributionId: result.contributionId } : {}),
        ...(result.resource ? { resourceId: result.resource.id, resourceKind: result.resource.resourceKind } : {}),
        ...(result.cardName ? { cardName: result.cardName } : {}),
      })
      return
    }
    const resource = await unpackPromptResourceFile(inputFile, outputDirectory, { id: values.id })
    output({
      input: inputFile,
      out: outputDirectory,
      resourceId: resource.id,
      resourceKind: resource.resourceKind,
    })
    return
  }

  const directories = paths.map(path => resolve(path))
  if (new Set(directories).size !== directories.length) throw new ValidationCliError('Duplicate directory', 'cli.duplicate_directory')
  if (command === 'check') {
    for (const directory of directories) { const resource = await loadResourceAuthoring(directory); output({ directory, resourceId: resource.id, valid: true, scope: 'offline-structure' }) }
    return
  }
  const states = await Promise.all(directories.map(readState))
  const endpoint = validateLoopbackEndpoint(values.endpoint ?? states[0]?.endpoint ?? '')
  if (states.some(state => state && validateLoopbackEndpoint(state.endpoint) !== endpoint)) throw new ValidationCliError('Directory is bound to a different endpoint', 'cli.endpoint_mismatch')
  const client = await connectStudioClient(endpoint, { token: values.token })
  if (command === 'export') {
    if (directories.length !== 1 || !values.resource) throw new ValidationCliError('export requires one directory and --resource ID', 'cli.invalid_args')
    const snapshot = await client.application.captureResourceAuthoring<Snapshot>({ resourceId: values.resource })
    await writeResourceAuthoring(directories[0]!, snapshot.resource)
    await saveState(directories[0]!, endpoint, snapshot)
    output({ directory: directories[0], resourceId: snapshot.resource.id, version: snapshot.version })
    return
  }
  if (values.create && command !== 'apply') throw new ValidationCliError('--create is only allowed for apply', 'cli.invalid_args')
  const run = async () => {
    const resources = await Promise.all(directories.map(async directory => {
      const resource = await loadResourceAuthoring(directory)
      const state = await readState(directory)
      if (values.create) {
        if (state) throw new ValidationCliError('--create refuses an already bound directory', 'cli.already_bound')
        return { resource, create: true as const }
      }
      const binding = state?.resources.find(item => item.directory === '.' && item.resourceId === resource.id)
      if (!binding || !state || validateLoopbackEndpoint(state.endpoint) !== endpoint) throw new ValidationCliError(`Directory is not bound to this resource and endpoint: ${directory}`, 'cli.not_bound')
      return { resource, expectedVersion: binding.version, expectedDigest: binding.digest }
    }))
    if (command === 'diff') { output(await client.application.diffResourceAuthoring({ resources })); return }
    const result = await client.application.applyResourceAuthoring<{ resources: Snapshot[] }>({ resources })
    try {
      for (const [index, item] of resources.entries()) {
        const snapshot = result.resources.find(value => value.resource.id === item.resource.id)
        if (!snapshot) throw new Error(`Missing committed resource: ${item.resource.id}`)
        await saveState(directories[index]!, endpoint, snapshot)
      }
    } catch (error) {
      throw new AuthoringCliError(`Database committed but local binding could not be saved. Do not repeat --create; export committed IDs to a new directory to recover. ${String(error)}`, EXIT_CODE.RUNTIME_ERROR, 'cli.state_save_failed')
    }
    output({ applied: result.resources.map(({ resource, version, digest }) => ({ resourceId: resource.id, version, digest })) })
  }
  if (command !== 'watch') { await run(); return }
  let stopped = false, pending = false, running = false, timer: ReturnType<typeof setTimeout> | undefined
  const watchers: ReturnType<typeof watch>[] = []
  const close = () => { stopped = true; if (timer) clearTimeout(timer); for (const watcher of watchers) watcher.close() }
  const drain = async () => {
    if (running || stopped) return
    running = true
    try {
      while (pending && !stopped) {
        pending = false
        try { await run() } catch (error) {
          report(error)
          if (resolveCliExitCode(error) === EXIT_CODE.SYNC_CONFLICT) { process.exitCode = EXIT_CODE.SYNC_CONFLICT; close() }
        }
      }
    } finally { running = false }
  }
  for (const directory of directories) watchers.push(watch(directory, { recursive: true }, (_event, filename) => {
    if (filename?.toString().split(/[\\/]/).includes('.loom')) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { pending = true; void drain() }, 250)
  }))
  for (const watcher of watchers) watcher.on('error', error => { report(error); process.exitCode = EXIT_CODE.RUNTIME_ERROR; close() })
  process.once('SIGINT', close); process.once('SIGTERM', close)
  pending = true
  await drain()
}
main().catch(error => {
  report(error)
  process.exitCode = resolveCliExitCode(error)
})
