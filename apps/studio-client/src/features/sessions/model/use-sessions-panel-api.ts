import { useEffect, useState } from 'react'
import type { StudioApi } from '../../../shared/api/studio-api.js'

export type ConvertedChat = {
  title: string
  messages: Array<{ content: string; createdAt?: string }>
}

export function parseConvertedChat(value: unknown): ConvertedChat {
  if (
    !value
    || typeof value !== 'object'
    || !('title' in value)
    || typeof value.title !== 'string'
    || !('messages' in value)
    || !Array.isArray(value.messages)
  ) {
    throw new Error('Chat converter returned an invalid conversation')
  }
  return {
    title: value.title,
    messages: value.messages.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !('content' in entry) || typeof entry.content !== 'string') {
        throw new Error('Chat converter returned an invalid message')
      }
      if ('createdAt' in entry && entry.createdAt !== undefined && typeof entry.createdAt !== 'string') {
        throw new Error('Chat converter returned an invalid message timestamp')
      }
      return {
        content: entry.content,
        ...('createdAt' in entry && typeof entry.createdAt === 'string' ? { createdAt: entry.createdAt } : {}),
      }
    }),
  }
}

export async function importSillyTavernChatHistory(
  api: StudioApi,
  input: { cardId: string; jsonl: string; titleOverride?: string },
) {
  const converted = parseConvertedChat(
    await api.extensionRuntime.call('sillytavern.importer.convertChat', { jsonl: input.jsonl }),
  )
  const result = await api.narratives.importHistory({
    cardId: input.cardId,
    title: input.titleOverride ?? converted.title,
    messages: converted.messages,
  })
  return {
    timeline: result.timeline,
    messageCount: converted.messages.length,
  }
}

export async function exportTimelineArchive(api: StudioApi, timelineId: string) {
  return api.narratives.exportArchive(timelineId)
}

export async function importTimelineArchive(api: StudioApi, archiveText: string) {
  return api.narratives.importArchive(archiveText)
}

export function useSessionSummaryProgress(
  api: StudioApi | undefined,
  sessionId: string,
  sessionUpdatedAt: string,
  enabled: boolean,
) {
  const [summaryProgress, setSummaryProgress] = useState<{ through?: number; error?: string }>()
  useEffect(() => {
    if (!enabled || !api) return
    let active = true
    setSummaryProgress(undefined)
    void api.agentSessions.memory({ agentSessionId: sessionId }).then(
      memory => {
        if (active) setSummaryProgress({ through: memory.summary ? memory.coverage.messages.retired : undefined })
      },
      error => {
        if (active) setSummaryProgress({ error: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => { active = false }
  }, [api, sessionId, sessionUpdatedAt, enabled])

  return summaryProgress
}
