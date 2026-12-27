import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import type { AuthoringNode, AuthoringResource, JsonObject } from '@loom-studio/shared'
import {
  compilePromptDataModel,
  createVariableRenderContext,
  renderVariableMacros,
  type ActivationFacts,
  type ObservationBuild,
  type PromptActivation,
  type PromptContribution,
  type SourceNode,
} from '@loom-studio/application-runtime/prompt-engine'
import { loadResourceAuthoring } from './resource-authoring.js'
import { parseSimpleStateYaml } from './state-authoring.js'
import { estimateTokens } from './lint.js'
import { ValidationCliError } from './errors.js'

export type OfflinePreviewInput = {
  input?: string
  facts?: ActivationFacts
  state?: JsonObject
  macros?: Record<string, string>
  history?: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>
  keywordScanDepth?: number
}

export type OfflinePreviewActivationSummary = {
  id: string
  title?: string
  nodeKind?: string
  active: boolean
  reason: string
  activationKind?: string
  targetAnchorIds?: string[]
}

export type OfflinePreviewResult = {
  target: string
  mode: 'offline'
  resourceIds: string[]
  estimatedTokens: number
  messages: Array<{ role: string; content: string; fragmentIds: string[] }>
  activations: OfflinePreviewActivationSummary[]
  macroReads: Array<{ requestedPath: string; resolvedPath?: string; source?: string; value?: unknown }>
  macroDiagnostics: Array<{ code: string; message: string }>
}

export type OfflinePreviewCase = OfflinePreviewInput & {
  name: string
  expectContains?: string[]
  expectNotContains?: string[]
  expectActivated?: string[]
  expectNotActivated?: string[]
  expectTokenUnder?: number
}

export type OfflinePreviewCaseResult = {
  name: string
  ok: boolean
  failures: string[]
  estimatedTokens: number
  activatedIds: string[]
  messages: Array<{ role: string; content: string; fragmentIds: string[] }>
}

export type OfflinePreviewBatchResult = {
  ok: boolean
  mode: 'offline'
  target: string
  totalCases: number
  passedCases: number
  failedCases: number
  cases: OfflinePreviewCaseResult[]
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function discoverAuthoringResources(targetPath: string): Promise<{
  presets: AuthoringResource[]
  lores: AuthoringResource[]
  initialState?: JsonObject
}> {
  const abs = resolve(targetPath)
  const presets: AuthoringResource[] = []
  const lores: AuthoringResource[] = []
  let initialState: JsonObject | undefined

  if (await exists(join(abs, 'resource.yaml'))) {
    const res = await loadResourceAuthoring(abs)
    if (res.resourceKind === 'preset') presets.push(res)
    else lores.push(res)
    return { presets, lores }
  }

  const authoringRoot = (await exists(join(abs, 'authoring'))) ? join(abs, 'authoring') : abs
  const stateCandidates = [
    join(authoringRoot, 'state', 'state.yaml'),
    join(authoringRoot, 'state.yaml'),
  ]
  for (const statePath of stateCandidates) {
    if (await exists(statePath)) {
      const stateText = await readFile(statePath, 'utf8')
      parseSimpleStateYaml(stateText, statePath)
      const rawState = parseDocument(stateText, { schema: 'core' }).toJS({ maxAliasCount: 0 }) as Record<string, unknown> | null
      if (rawState?.initial && typeof rawState.initial === 'object' && !Array.isArray(rawState.initial)) {
        initialState = rawState.initial as JsonObject
      }
      break
    }
  }

  const loadedDirs = new Set<string>()
  const loadIfResource = async (candidate: string) => {
    const resolvedCandidate = resolve(candidate)
    if (loadedDirs.has(resolvedCandidate)) return
    if (await exists(join(resolvedCandidate, 'resource.yaml'))) {
      loadedDirs.add(resolvedCandidate)
      const res = await loadResourceAuthoring(resolvedCandidate)
      if (res.resourceKind === 'preset') presets.push(res)
      else lores.push(res)
    }
  }

  for (const sub of ['preset', 'presets', 'lore']) {
    const dir = join(authoringRoot, sub)
    if (!(await exists(dir))) continue
    await loadIfResource(dir)
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      await loadIfResource(join(dir, entry.name))
    }
  }

  if (presets.length === 0 && lores.length === 0) {
    throw new ValidationCliError(`No authoring resource (resource.yaml) found under: ${abs}`, 'preview.no_resources')
  }

  return { presets, lores, ...(initialState ? { initialState } : {}) }
}

function toPromptActivation(raw: unknown): PromptActivation | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  return raw as PromptActivation
}

function flattenPresetToSourceNodes(resource: AuthoringResource): SourceNode[] {
  const nodes: SourceNode[] = []
  const visit = (node: AuthoringNode, parentId: string | null, index: number, inheritedDisabled: boolean) => {
    const caps = (node.capabilities ?? {}) as Record<string, unknown>
    const enabled = inheritedDisabled ? false : node.enabled !== false
    nodes.push({
      id: node.id,
      sourceId: resource.id,
      parentId,
      displayName: node.label || node.id,
      orderIndex: index,
      kind: node.kind,
      meta: node.meta,
      body: node.body,
      enabled,
      capabilities: {
        ...(caps.activation ? { activation: toPromptActivation(caps.activation) } : {}),
        ...(typeof caps.targetAnchorId === 'string' ? { targetAnchorId: caps.targetAnchorId } : {}),
        ...(typeof caps.localDepth === 'number' ? { localDepth: caps.localDepth } : {}),
        ...(caps.roleHint === 'system' || caps.roleHint === 'user' || caps.roleHint === 'assistant'
          ? { roleHint: caps.roleHint }
          : {}),
      },
      evidence: { resourceId: resource.id, original: node.body },
    })
    for (const [childIndex, child] of (node.children ?? []).entries()) {
      visit(child, node.id, childIndex, !enabled)
    }
  }
  visit(resource.rootNode, null, 0, false)
  return nodes
}

function flattenLoreToContributions(resource: AuthoringResource): {
  sourceNodes: SourceNode[]
  contributions: PromptContribution[]
  anchors: Set<string>
} {
  const sourceNodes: SourceNode[] = []
  const contributions: PromptContribution[] = []
  const anchors = new Set<string>()

  const visit = (
    node: AuthoringNode,
    parentId: string | null,
    index: number,
    inheritedDisabled: boolean,
    inheritedAnchor: string | undefined,
  ) => {
    const caps = (node.capabilities ?? {}) as Record<string, unknown>
    const enabled = inheritedDisabled ? false : node.enabled !== false
    const anchorId = typeof caps.targetAnchorId === 'string' && caps.targetAnchorId.trim()
      ? caps.targetAnchorId.trim()
      : inheritedAnchor

    const activation = toPromptActivation(caps.activation)
    sourceNodes.push({
      id: node.id,
      sourceId: resource.id,
      parentId,
      displayName: node.label || node.id,
      orderIndex: index,
      kind: node.kind,
      body: node.body,
      enabled,
      capabilities: {
        ...(activation ? { activation } : {}),
        ...(anchorId ? { targetAnchorId: anchorId } : {}),
      },
      evidence: { resourceId: resource.id, original: node.body },
    })

    if (node.kind === 'entry' && typeof node.body === 'string' && node.body.trim().length > 0) {
      const resolvedAnchor = anchorId ?? 'lore'
      anchors.add(resolvedAnchor)
      contributions.push({
        id: `${resource.id}:${node.id}`,
        sourceRef: { kind: 'lore', sourceId: resource.id, sourceNodeId: node.id },
        content: node.body,
        capabilities: {
          ...(activation ? { activation } : {}),
          targetAnchorId: resolvedAnchor,
          ...(typeof caps.localDepth === 'number' ? { localDepth: caps.localDepth } : {}),
          ...(caps.roleHint === 'system' || caps.roleHint === 'user' || caps.roleHint === 'assistant'
            ? { roleHint: caps.roleHint }
            : {}),
        },
      })
    }

    for (const [childIndex, child] of (node.children ?? []).entries()) {
      visit(child, node.id, childIndex, !enabled, anchorId)
    }
  }

  visit(resource.rootNode, null, 0, false, undefined)
  return { sourceNodes, contributions, anchors }
}

function createSyntheticPresetSkeleton(anchors: Iterable<string>): { skeletonRootId: string; sourceNodes: SourceNode[] } {
  const rootId = '__offline_preview_root__'
  const sysId = '__offline_preview_system__'
  const anchorList = [...new Set([...anchors])]
  if (anchorList.length === 0) anchorList.push('lore')

  const nodes: SourceNode[] = [
    {
      id: rootId,
      sourceId: '__offline_preview__',
      parentId: null,
      displayName: 'Offline Preview Root',
      orderIndex: 0,
      kind: 'module',
      enabled: true,
    },
    {
      id: sysId,
      sourceId: '__offline_preview__',
      parentId: rootId,
      displayName: 'System Message',
      orderIndex: 0,
      kind: 'message',
      enabled: true,
      capabilities: { roleHint: 'system' },
    },
  ]

  anchorList.forEach((anchorId, idx) => {
    nodes.push({
      id: `__offline_slot_${anchorId}__`,
      sourceId: '__offline_preview__',
      parentId: sysId,
      displayName: `Slot ${anchorId}`,
      orderIndex: idx,
      kind: 'virtual',
      enabled: true,
      capabilities: { targetAnchorId: anchorId },
    })
  })

  return { skeletonRootId: rootId, sourceNodes: nodes }
}

export async function previewAuthoringOffline(
  targetPath: string,
  input: OfflinePreviewInput = {},
): Promise<OfflinePreviewResult> {
  const abs = resolve(targetPath)
  const { presets, lores, initialState } = await discoverAuthoringResources(abs)
  const resourceIds = [...presets.map(p => p.id), ...lores.map(l => l.id)]

  const sourceNodes: SourceNode[] = []
  const contributions: PromptContribution[] = []
  const loreAnchors = new Set<string>()
  const mergedMacros: Record<string, string> = {}

  for (const preset of presets) {
    Object.assign(mergedMacros, preset.macros ?? {})
  }
  for (const lore of lores) {
    const flattened = flattenLoreToContributions(lore)
    sourceNodes.push(...flattened.sourceNodes)
    contributions.push(...flattened.contributions)
    for (const a of flattened.anchors) loreAnchors.add(a)
  }

  let skeletonRootId: string
  if (presets.length > 0) {
    const primaryPreset = presets[0]!
    sourceNodes.push(...flattenPresetToSourceNodes(primaryPreset))
    skeletonRootId = primaryPreset.rootNode.id
  } else {
    const synthetic = createSyntheticPresetSkeleton(loreAnchors)
    sourceNodes.push(...synthetic.sourceNodes)
    skeletonRootId = synthetic.skeletonRootId
  }

  if (input.history && input.history.length > 0) {
    contributions.push({
      id: '__offline_session_history__',
      sourceRef: { kind: 'sessionHistory', sourceId: '__offline__', sourceNodeId: '__offline_session_history__' },
      content: '',
      messages: input.history.map(item => ({ role: item.role, content: item.content })),
      capabilities: { targetAnchorId: 'session.history' },
    })
  }

  const observation: ObservationBuild = {}
  const mergedState: JsonObject = {
    ...(initialState ?? {}),
    ...(input.state ?? {}),
  }
  const mergedFacts: ActivationFacts = {
    ...mergedState,
    ...(input.facts ?? {}),
  }

  const compiled = compilePromptDataModel(
    {
      sourceNodes,
      contributions,
      skeletonRootId,
      currentInput: input.input ?? '',
      keywordScanDepth: input.keywordScanDepth,
      activationFacts: mergedFacts,
    },
    observation,
  )

  const renderContext = createVariableRenderContext({
    timeline: mergedState,
    computed: {
      ...mergedMacros,
      ...(input.macros ?? {}),
      input: input.input ?? '',
    },
  })

  const renderedMessages = compiled.messages.map((msg, idx) => {
    const renderedText = renderVariableMacros(msg.content, renderContext, {
      hostId: `message.${idx}`,
      stage: 'offline-preview',
    })
    return {
      role: msg.role,
      content: renderedText,
      fragmentIds: msg.fragmentIds,
    }
  })

  const macroReads: OfflinePreviewResult['macroReads'] = (renderContext.trace?.reads ?? []).map(read => ({
    requestedPath: read.requestedPath,
    resolvedPath: read.resolvedPath,
    source: read.source,
    value: read.value,
  }))
  const macroDiagnostics: OfflinePreviewResult['macroDiagnostics'] = (renderContext.trace?.diagnostics ?? []).map(diag => ({
    code: diag.code,
    message: 'message' in diag && typeof diag.message === 'string' ? diag.message : JSON.stringify(diag),
  }))

  const fullText = renderedMessages.map(m => `[${m.role}]\n${m.content}`).join('\n\n')
  const activations: OfflinePreviewActivationSummary[] = (observation.sources ?? [])
    .filter(src => !src.id.startsWith('__offline_'))
    .map(src => ({
      id: src.id,
      ...(src.title ? { title: src.title } : {}),
      ...(src.nodeKind ? { nodeKind: src.nodeKind } : {}),
      active: Boolean(src.active),
      reason: src.reason ?? '',
      ...(src.activationKind ? { activationKind: src.activationKind } : {}),
      ...(src.targetAnchorIds ? { targetAnchorIds: src.targetAnchorIds } : {}),
    }))

  return {
    target: abs,
    mode: 'offline',
    resourceIds,
    estimatedTokens: estimateTokens(fullText),
    messages: renderedMessages,
    activations,
    macroReads,
    macroDiagnostics,
  }
}

export function parseOfflinePreviewCasesYaml(text: string, sourcePath = 'preview-cases.yaml'): OfflinePreviewCase[] {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) {
    throw new ValidationCliError(
      `${sourcePath}: ${[...doc.errors, ...doc.warnings].map(e => e.message).join('; ')}`,
      'preview.invalid_cases_yaml',
    )
  }
  const raw = doc.toJS({ maxAliasCount: 0 })
  const rawCases = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).cases))
      ? (raw as Record<string, unknown>).cases as unknown[]
      : null

  if (!rawCases || rawCases.length === 0) {
    throw new ValidationCliError(`${sourcePath}: Expected a non-empty "cases" array`, 'preview.empty_cases')
  }

  return rawCases.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationCliError(`${sourcePath}: cases[${idx}] must be an object`, 'preview.invalid_case')
    }
    const c = item as Record<string, unknown>
    const name = typeof c.name === 'string' && c.name.trim() ? c.name.trim() : `case-${idx + 1}`
    return {
      name,
      ...(typeof c.input === 'string' ? { input: c.input } : {}),
      ...(c.facts && typeof c.facts === 'object' && !Array.isArray(c.facts) ? { facts: c.facts as ActivationFacts } : {}),
      ...(c.state && typeof c.state === 'object' && !Array.isArray(c.state) ? { state: c.state as JsonObject } : {}),
      ...(c.macros && typeof c.macros === 'object' && !Array.isArray(c.macros)
        ? { macros: Object.fromEntries(Object.entries(c.macros as Record<string, unknown>).map(([k, v]) => [k, String(v)])) }
        : {}),
      ...(Array.isArray(c.expectContains) ? { expectContains: c.expectContains.map(String) } : {}),
      ...(Array.isArray(c.expectNotContains) ? { expectNotContains: c.expectNotContains.map(String) } : {}),
      ...(Array.isArray(c.expectActivated) ? { expectActivated: c.expectActivated.map(String) } : {}),
      ...(Array.isArray(c.expectNotActivated) ? { expectNotActivated: c.expectNotActivated.map(String) } : {}),
      ...(typeof c.expectTokenUnder === 'number' && Number.isFinite(c.expectTokenUnder) ? { expectTokenUnder: c.expectTokenUnder } : {}),
    }
  })
}

export async function loadOfflinePreviewCasesFile(filePath: string): Promise<OfflinePreviewCase[]> {
  const text = await readFile(filePath, 'utf8')
  return parseOfflinePreviewCasesYaml(text, filePath)
}

export async function runOfflinePreviewCases(
  targetPath: string,
  cases: OfflinePreviewCase[],
): Promise<OfflinePreviewBatchResult> {
  const abs = resolve(targetPath)
  const results: OfflinePreviewCaseResult[] = []

  for (const item of cases) {
    const preview = await previewAuthoringOffline(abs, item)
    const fullText = preview.messages.map(m => `[${m.role}]\n${m.content}`).join('\n\n')
    const activatedIds = preview.activations.filter(a => a.active).map(a => a.id)
    const activatedSet = new Set(activatedIds)
    const failures: string[] = []

    for (const needle of item.expectContains ?? []) {
      if (!fullText.includes(needle)) {
        failures.push(`Expected prompt to contain ${JSON.stringify(needle)}`)
      }
    }
    for (const forbidden of item.expectNotContains ?? []) {
      if (fullText.includes(forbidden)) {
        failures.push(`Expected prompt NOT to contain ${JSON.stringify(forbidden)}`)
      }
    }
    for (const id of item.expectActivated ?? []) {
      if (!activatedSet.has(id)) {
        failures.push(`Expected node/entry "${id}" to be activated`)
      }
    }
    for (const id of item.expectNotActivated ?? []) {
      if (activatedSet.has(id)) {
        failures.push(`Expected node/entry "${id}" NOT to be activated`)
      }
    }
    if (item.expectTokenUnder !== undefined && preview.estimatedTokens >= item.expectTokenUnder) {
      failures.push(`Estimated tokens ${preview.estimatedTokens} exceeded budget ${item.expectTokenUnder}`)
    }

    results.push({
      name: item.name,
      ok: failures.length === 0,
      failures,
      estimatedTokens: preview.estimatedTokens,
      activatedIds,
      messages: preview.messages,
    })
  }

  const passedCases = results.filter(r => r.ok).length
  const failedCases = results.length - passedCases

  return {
    ok: failedCases === 0,
    mode: 'offline',
    target: abs,
    totalCases: results.length,
    passedCases,
    failedCases,
    cases: results,
  }
}
