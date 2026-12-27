import type { Translator } from '../../../shared/i18n/index.js'
import type { Card, JsonObject, NarrativeBranch, NarrativeNode, NarrativeTimeline, PromptProjection, ProviderMessage } from '../../../entities/index.js'
import type { ActivationFacts } from './activation-control.js'

export type PromptBuildStep = {
  title: string
  rows: Array<{
    label: string
    value: string
  }>
}

export function buildPromptBuildSteps(input: {
  card?: Card
  userName?: string
  timeline?: NarrativeTimeline
  branch?: NarrativeBranch
  nodes?: NarrativeNode[]
  input: string
  messages?: ProviderMessage[]
  projection?: PromptProjection
  activationFacts?: ActivationFacts
  promptBuildTrace?: unknown
  session?: { cardSnapshot?: Card }
}, t: Translator): PromptBuildStep[] {
  const card = input.card ?? input.session?.cardSnapshot
  const traceSources = readTraceSources(input.promptBuildTrace)
  const loreSources = traceSources.filter(source =>
    source.nodeKind === 'entry'
    && (source.activationKind === 'keyword' || source.activationKind === 'condition' || Boolean(source.resourceId)),
  )
  const activeLore = loreSources.filter(source => source.active)
  const inactiveLore = loreSources.length - activeLore.length
  const projectionSteps = input.projection ? buildProjectionSteps(input.projection) : []
  const traceRowCount = readTraceRowCount(input.promptBuildTrace, input.messages)
  const hasPresetSource = traceSources.some(source => source.nodeKind === 'virtual' || source.nodeKind === 'message' || source.nodeKind === 'folder')

  return [
    {
      title: t('prompt.step.sourceSet'),
      rows: [
        { label: t('prompt.label.cardSnapshot'), value: card?.name ?? t('prompt.value.none') },
        { label: t('prompt.label.userMacro'), value: input.userName?.trim() || t('prompt.value.userFallback') },
        { label: t('prompt.label.preset'), value: hasPresetSource ? t('prompt.value.system') : t('prompt.value.none') },
        { label: t('prompt.label.branch'), value: input.branch ? shortId(input.branch.id) : t('prompt.value.none') },
        { label: t('prompt.label.narrativeChat'), value: t('prompt.value.acceptedEntries', { count: input.nodes?.length ?? 0 }) },
        { label: t('prompt.label.currentInput'), value: input.input.trim() || t('prompt.value.empty') },
      ],
    },
    {
      title: t('prompt.step.activationPass'),
      rows: [
        { label: t('prompt.label.lore'), value: t('prompt.value.activeInactive', { active: activeLore.length, inactive: inactiveLore }) },
        { label: t('prompt.label.runtimeFacts'), value: readActivationFacts(input.activationFacts, t) },
        { label: t('prompt.label.activeEntries'), value: readActiveEntryLabels(activeLore, t) },
        { label: t('prompt.label.inactiveReasons'), value: readInactiveReasons(loreSources, t) },
        { label: t('prompt.label.macroPass'), value: t('prompt.value.macroExpanded') },
      ],
    },
    {
      title: t('prompt.step.zoneProjection'),
      rows: [
        { label: t('prompt.label.stablePrefix'), value: input.messages?.some(message => message.role === 'system') ? t('prompt.value.systemPrefix') : t('prompt.value.notPreviewed') },
        { label: t('prompt.label.narrativeContext'), value: input.nodes && input.nodes.length > 0 ? t('prompt.value.branchPath') : t('prompt.value.noAcceptedEntries') },
        { label: t('prompt.label.currentTurn'), value: input.input.trim().length > 0 ? t('prompt.value.currentInputAppended') : t('prompt.value.noInput') },
        { label: 'Active sources', value: traceSources.length > 0 ? String(traceSources.filter(s => s.active).length) : t('prompt.value.notPreviewed') },
      ],
    },
    ...projectionSteps,
    {
      title: t('prompt.step.finalPayload'),
      rows: [
        { label: t('prompt.label.providerShape'), value: t('prompt.value.providerShape') },
        { label: t('prompt.label.messages'), value: input.messages ? input.messages.map(message => message.role).join(' -> ') : t('prompt.value.clickPreviewOrSend') },
        { label: 'Core status', value: readCoreTraceStatus(input.promptBuildTrace, t) },
        { label: 'Trace rows', value: traceRowCount !== undefined ? String(traceRowCount) : t('prompt.value.notPreviewed') },
      ],
    },
  ]
}

type TraceSourceEntry = {
  id: string
  title?: string
  path?: string
  nodeKind?: string
  resourceId?: string
  activationKind?: string
  active: boolean
  reason?: string
}

function readTraceSources(trace: unknown): TraceSourceEntry[] {
  if (!isObject(trace)) return []
  const observation = isObject(trace.observation) ? trace.observation : undefined
  const rawSources = Array.isArray(observation?.sources)
    ? observation.sources
    : Array.isArray(trace.sources)
      ? trace.sources
      : undefined
  if (!rawSources) return []
  return rawSources.flatMap(item => {
    if (!isObject(item) || typeof item.id !== 'string') return []
    return [{
      id: item.id,
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
      ...(typeof item.path === 'string' ? { path: item.path } : {}),
      ...(typeof item.nodeKind === 'string' ? { nodeKind: item.nodeKind } : {}),
      ...(typeof item.resourceId === 'string' ? { resourceId: item.resourceId } : {}),
      ...(typeof item.activationKind === 'string' ? { activationKind: item.activationKind } : {}),
      active: item.active === true,
      ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
    }]
  })
}

function readTraceRowCount(trace: unknown, messages: ProviderMessage[] | undefined): number | undefined {
  const sources = readTraceSources(trace)
  if (sources.length > 0) return sources.length
  return messages?.length
}

function buildProjectionSteps(projection: PromptProjection): PromptBuildStep[] {
  if (!projection.zones) return []
  return projection.zones.map(zone => ({
    title: `Zone: ${zone.displayName}`,
    rows: zone.slots.map(slot => ({
      label: slot.orderSource,
      value: `${slot.slotKey} -> ${slot.fragments.map(fragment => fragment.id).join(' -> ')}`,
    })),
  }))
}

function readActiveEntryLabels(entries: TraceSourceEntry[], t: Translator): string {
  const labels = entries.map(entry => entry.title || entry.path || entry.id || t('prompt.value.untitled'))
  return labels.join(', ') || t('prompt.value.activeEntryListEmpty')
}

function readInactiveReasons(entries: TraceSourceEntry[], t: Translator): string {
  const rows = entries
    .filter(row => !row.active)
    .map(row => `${row.title || row.path || row.id}: ${row.reason ?? t('prompt.value.noActivationReason')}`)
  return rows.join(', ') || t('prompt.value.none')
}

function readActivationFacts(facts: ActivationFacts | undefined, t: Translator): string {
  if (!facts) return t('prompt.value.none')

  return facts.tags.length > 0
    ? t('prompt.value.runtimeFactsWithTags', { mode: facts['agent.mode'], tags: facts.tags.join(', ') })
    : t('prompt.value.runtimeFacts', { mode: facts['agent.mode'] })
}

function readCoreTraceStatus(trace: unknown, t: Translator): string {
  if (!isObject(trace)) return t('prompt.value.notPreviewed')
  return typeof trace.status === 'string' ? trace.status : t('prompt.value.notPreviewed')
}

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function shortId(value: string): string {
  return value.slice(0, 8)
}
