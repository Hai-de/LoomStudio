import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { AuthoringNode, AuthoringResource } from '@loom-studio/shared'
import { estimateTokens } from './lint.js'
import { loadResourceAuthoring } from './resource-authoring.js'
import { checkSimpleStateFile } from './state-authoring.js'
import type { StudioRpcClient } from './studio-client.js'

export type InspectResourceSummary = {
  directory: string
  id: string
  resourceKind: 'preset' | 'lore'
  label: string
  macros: Array<{ name: string; optionCount: number }>
  anchors: string[]
  entries: Array<{
    id: string
    label: string
    enabled: boolean
    trigger?: string
    keywords?: string[]
    estimatedTokens: number
  }>
  nextNumericPrefixByDir: Record<string, string>
  toolMounts: Array<{
    orderIndex: number
    defaultEnabled: boolean
    target: string
    anchor?: string
  }>
  loreMounts: Array<{ kind: string; id: string }>
}

export type InspectOfflineResult = {
  mode: 'offline'
  target: string
  manifest?: {
    id?: string
    version?: string
    kind?: string
    displayName?: string
    dependencies: string[]
    promptResources: string[]
    agentTools: string[]
    loomScripts: string[]
  }
  resources: InspectResourceSummary[]
  state?: {
    file: string
    variables: Array<{ path: string; templateId?: string }>
    entityTypes: Array<{ id: string; collectionPath: string }>
    entityCount: number
  }
  scripts: string[]
  subExtensions: string[]
}

function collectNodes(node: AuthoringNode, out: AuthoringNode[] = []): AuthoringNode[] {
  out.push(node)
  for (const child of node.children ?? []) {
    collectNodes(child, out)
  }
  return out
}

async function computeNextNumericPrefixes(rootDir: string, currentDir = rootDir, out: Record<string, string> = {}): Promise<Record<string, string>> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  let maxNum = 0
  for (const entry of entries) {
    const match = /^(\d+)-/.exec(entry.name)
    if (match) {
      const value = Number(match[1])
      if (Number.isSafeInteger(value) && value > maxNum) maxNum = value
    }
    if (entry.isDirectory() && !['.loom', 'macros', 'node_modules', '.git'].includes(entry.name)) {
      await computeNextNumericPrefixes(rootDir, join(currentDir, entry.name), out)
    }
  }
  const rel = relative(rootDir, currentDir) || '.'
  const next = maxNum === 0 ? 10 : Math.ceil((maxNum + 1) / 10) * 10
  out[rel] = String(next).padStart(3, '0')
  return out
}

async function summarizeResource(dir: string, rootDir: string, resource: AuthoringResource): Promise<InspectResourceSummary> {
  const nodes = collectNodes(resource.rootNode)
  const anchors = new Set<string>()
  const entries: InspectResourceSummary['entries'] = []

  for (const node of nodes) {
    if (node.kind === 'virtual' && typeof node.capabilities?.targetAnchorId === 'string') {
      anchors.add(node.capabilities.targetAnchorId)
    }
    if (node.kind === 'entry') {
      const caps = (node.capabilities ?? {}) as Record<string, unknown>
      const trigger = typeof caps.trigger === 'string' ? caps.trigger : undefined
      const keywords = Array.isArray(caps.keywords)
        ? caps.keywords.filter((k): k is string => typeof k === 'string')
        : undefined
      entries.push({
        id: node.id,
        label: node.label,
        enabled: node.enabled !== false,
        ...(trigger ? { trigger } : {}),
        ...(keywords?.length ? { keywords } : {}),
        estimatedTokens: estimateTokens(node.body ?? ''),
      })
    }
  }

  const macroNames = new Set<string>([
    ...Object.keys(resource.macros ?? {}),
    ...Object.keys(resource.macroOptions ?? {}),
  ])
  const macros = [...macroNames].sort().map(name => ({
    name,
    optionCount: resource.macroOptions?.[name]?.length ?? 0,
  }))

  const toolMounts = (resource.toolMounts ?? []).map(mount => ({
    orderIndex: mount.orderIndex,
    defaultEnabled: mount.defaultEnabled,
    target: mount.reference
      ? mount.reference.kind === 'host'
        ? `host:${mount.reference.toolId}`
        : mount.reference.kind === 'package'
          ? `package:${mount.reference.contributionId}`
          : `external:${mount.reference.packageId}/${mount.reference.contributionId}`
      : `tool:${mount.toolId ?? 'unknown'}`,
    ...(mount.content?.targetAnchorId ? { anchor: mount.content.targetAnchorId } : {}),
  }))

  const loreMounts = (resource.loreMounts ?? []).map(ref => ({
    kind: ref.kind,
    id: ref.kind === 'package' ? ref.contributionId : ref.resourceId,
  }))

  return {
    directory: relative(rootDir, dir) || '.',
    id: resource.id,
    resourceKind: resource.resourceKind,
    label: resource.rootNode.label,
    macros,
    anchors: [...anchors].sort(),
    entries,
    nextNumericPrefixByDir: await computeNextNumericPrefixes(dir),
    toolMounts,
    loreMounts,
  }
}

async function findFiles(rootDir: string, predicate: (name: string) => boolean, currentDir = rootDir, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 6) return out
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isFile() && predicate(entry.name)) {
      out.push(join(currentDir, entry.name))
    } else if (entry.isDirectory() && !['node_modules', '.git', '.loom', 'dist', 'tests'].includes(entry.name)) {
      await findFiles(rootDir, predicate, join(currentDir, entry.name), depth + 1, out)
    }
  }
  return out
}

export async function inspectAuthoringOffline(targetPath: string): Promise<InspectOfflineResult> {
  const resolved = resolve(targetPath)
  const info = await lstat(resolved)

  if (info.isFile()) {
    const compiled = await checkSimpleStateFile(resolved)
    return {
      mode: 'offline',
      target: resolved,
      resources: [],
      state: {
        file: resolved,
        variables: compiled.timelineStateBindings.map(b => ({ path: b.path, ...(b.templateId ? { templateId: b.templateId } : {}) })),
        entityTypes: (compiled.entityTypes ?? []).map(t => ({ id: t.id, collectionPath: t.collectionPath })),
        entityCount: compiled.entities?.length ?? 0,
      },
      scripts: [],
      subExtensions: [],
    }
  }

  let manifestSummary: InspectOfflineResult['manifest']
  try {
    const raw = JSON.parse(await readFile(join(resolved, 'manifest.json'), 'utf8')) as Record<string, unknown>
    const contributes = (raw.contributes && typeof raw.contributes === 'object' ? raw.contributes : {}) as Record<string, unknown>
    manifestSummary = {
      ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
      ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
      ...(typeof raw.kind === 'string' ? { kind: raw.kind } : {}),
      ...(typeof raw.displayName === 'string' ? { displayName: raw.displayName } : {}),
      dependencies: Array.isArray(raw.dependencies)
        ? raw.dependencies.map(d => (d && typeof d === 'object' && typeof (d as { id?: unknown }).id === 'string' ? (d as { id: string }).id : '')).filter(Boolean)
        : [],
      promptResources: Array.isArray(contributes.promptResources)
        ? contributes.promptResources.map(p => (p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string' ? (p as { id: string }).id : '')).filter(Boolean)
        : [],
      agentTools: Array.isArray(contributes.agentTools)
        ? contributes.agentTools.map(t => (t && typeof t === 'object' && typeof (t as { id?: unknown }).id === 'string' ? (t as { id: string }).id : '')).filter(Boolean)
        : [],
      loomScripts: Array.isArray(contributes.loomScripts)
        ? contributes.loomScripts.map(s => (s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string' ? (s as { id: string }).id : '')).filter(Boolean)
        : [],
    }
  } catch {
    // No manifest.json in standalone resource directory.
  }

  const resourceYamlPaths = await findFiles(resolved, name => name === 'resource.yaml')
  const resources: InspectResourceSummary[] = []
  for (const yamlPath of resourceYamlPaths) {
    const dir = resolve(yamlPath, '..')
    const resource = await loadResourceAuthoring(dir)
    resources.push(await summarizeResource(dir, resolved, resource))
  }

  let stateSummary: InspectOfflineResult['state']
  const stateFiles = await findFiles(resolved, name => name === 'state.yaml')
  if (stateFiles.length > 0) {
    const compiled = await checkSimpleStateFile(stateFiles[0]!)
    stateSummary = {
      file: relative(resolved, stateFiles[0]!) || 'state.yaml',
      variables: compiled.timelineStateBindings.map(b => ({ path: b.path, ...(b.templateId ? { templateId: b.templateId } : {}) })),
      entityTypes: (compiled.entityTypes ?? []).map(t => ({ id: t.id, collectionPath: t.collectionPath })),
      entityCount: compiled.entities?.length ?? 0,
    }
  }

  const scriptFiles = await findFiles(resolved, name => name.endsWith('.loom.js'))
  const scripts = scriptFiles.map(file => relative(resolved, file)).sort()

  const subExtensions: string[] = []
  try {
    const extDir = join(resolved, 'extensions')
    const extStat = await lstat(extDir)
    if (extStat.isDirectory()) {
      for (const entry of await readdir(extDir, { withFileTypes: true })) {
        if (entry.isDirectory()) subExtensions.push(entry.name)
      }
      subExtensions.sort()
    }
  } catch {
    // No extensions/ folder.
  }

  return {
    mode: 'offline',
    target: resolved,
    ...(manifestSummary ? { manifest: manifestSummary } : {}),
    resources,
    ...(stateSummary ? { state: stateSummary } : {}),
    scripts,
    subExtensions,
  }
}

export async function inspectRunOnline(
  client: StudioRpcClient,
  runId: string,
  options?: { full?: boolean },
): Promise<Record<string, unknown>> {
  const full = Boolean(options?.full)
  const observation = await client.observations.get({ id: runId }) as {
    record?: Record<string, unknown>
    children?: Array<Record<string, unknown>>
  } | null

  const record = observation?.record ?? null
  const children = observation?.children ?? []

  const builds: unknown[] = []
  const requests: unknown[] = []

  for (const child of children) {
    const childId = typeof child.id === 'string' ? child.id : undefined
    const childKind = typeof child.kind === 'string' ? child.kind : undefined
    if (!childId) continue
    if (childKind === 'build') {
      const detail = await client.observations.getBuild({ id: childId }) as Record<string, unknown> | null
      if (detail) {
        if (full) {
          builds.push(detail)
        } else {
          const build = (detail.build ?? {}) as Record<string, unknown>
          const projection = (build.projection ?? {}) as Record<string, unknown>
          const messages = Array.isArray(projection.messages) ? projection.messages : []
          builds.push({
            id: childId,
            status: detail.status,
            messageCount: messages.length,
            fragmentIds: messages.flatMap(m => (m && typeof m === 'object' && Array.isArray((m as { fragmentIds?: unknown }).fragmentIds) ? (m as { fragmentIds: string[] }).fragmentIds : [])),
          })
        }
      }
    } else if (childKind === 'request' || childKind === 'api') {
      const detail = await client.observations.getRequest({ id: childId }) as Record<string, unknown> | null
      if (detail) {
        if (full) {
          requests.push(detail)
        } else {
          const req = (detail.request ?? {}) as Record<string, unknown>
          requests.push({
            id: childId,
            status: detail.status,
            durationMs: detail.durationMs,
            modelId: detail.modelId,
            finishReason: req.finishReason,
            usage: req.usage,
            debug: detail.debug ?? req.debug,
            output: detail.output,
            diagnostic: detail.diagnostic,
          })
        }
      }
    }
  }

  const rawLogs = await client.logs.list({ limit: 100 }) as { records?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
  const allLogs = Array.isArray(rawLogs) ? rawLogs : (rawLogs?.records ?? [])
  const matchedLogs = allLogs.filter(entry => {
    const data = (entry.data ?? {}) as Record<string, unknown>
    return data.runId === runId || entry.correlationId === runId || entry.id === runId
  })

  return {
    mode: 'online-run',
    runId,
    full,
    observation: record,
    builds,
    requests,
    logs: full
      ? matchedLogs
      : matchedLogs.map(entry => ({
          timestamp: entry.timestamp,
          level: entry.level,
          event: entry.event,
          message: entry.message,
          ...(entry.data && typeof entry.data === 'object' && 'debug' in entry.data ? { debug: (entry.data as Record<string, unknown>).debug } : {}),
        })),
  }
}
