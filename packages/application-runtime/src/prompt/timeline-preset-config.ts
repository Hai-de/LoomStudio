import type { DocumentTransaction } from '@loom-studio/kernel/document-store'
import type { MacroSelectionMap } from '@loom-studio/shared'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments } from '../foundation/document-store.js'

export type TimelinePresetConfig = {
  timelineId: string
  presetId: string
  macroSelections: MacroSelectionMap
  version: number
}
export type TimelinePresetConfigContent = Omit<TimelinePresetConfig, 'version'>

export const timelineCardMacroPresetKey = '__card__'

export function timelinePresetConfigId(timelineId: string, presetId: string): string {
  return `timeline-preset-config:${JSON.stringify([timelineId, presetId])}`
}

export async function readTimelinePresetConfig(
  documents: DocumentTransaction, timelineId: string, presetId: string,
): Promise<TimelinePresetConfig> {
  const record = await documents.get(timelinePresetConfigId(timelineId, presetId))
  if (!record) return { timelineId, presetId, macroSelections: {}, version: 0 }
  if (record.type !== applicationDocumentTypes.timelinePresetConfig) throw new Error('Unexpected Timeline Preset configuration document')
  return { ...record.content as TimelinePresetConfigContent, version: record.version }
}

export async function readTimelineCardMacroConfig(
  documents: DocumentTransaction, timelineId: string,
): Promise<TimelinePresetConfig> {
  return readTimelinePresetConfig(documents, timelineId, timelineCardMacroPresetKey)
}

export async function readEffectiveTimelineMacroSelections(
  documents: DocumentTransaction, timelineId: string, presetId?: string,
): Promise<MacroSelectionMap> {
  const cardConfig = await readTimelineCardMacroConfig(documents, timelineId)
  if (!presetId) return { ...cardConfig.macroSelections }
  const presetConfig = await readTimelinePresetConfig(documents, timelineId, presetId)
  return { ...cardConfig.macroSelections, ...presetConfig.macroSelections }
}

export function splitMacroSelectionsByScope(selections: MacroSelectionMap): {
  cardSelections: MacroSelectionMap
  presetSelections: MacroSelectionMap
} {
  const cardSelections: MacroSelectionMap = {}
  const presetSelections: MacroSelectionMap = {}
  for (const [name, selection] of Object.entries(selections)) {
    const sourceId = typeof selection === 'string' ? selection : selection.sourceId
    if (sourceId.startsWith('card:')) cardSelections[name] = selection
    else presetSelections[name] = selection
  }
  return { cardSelections, presetSelections }
}

export async function listTimelinePresetConfigs(documents: DocumentTransaction, timelineId: string) {
  const records = await listDocuments<TimelinePresetConfigContent>(documents, applicationDocumentTypes.timelinePresetConfig)
  return records.filter(record => record.content.timelineId === timelineId)
}

export async function deleteTimelinePresetConfigs(documents: DocumentTransaction, timelineId: string): Promise<void> {
  for (const record of await listTimelinePresetConfigs(documents, timelineId)) {
    await documents.delete({ id: record.id})
  }
}
