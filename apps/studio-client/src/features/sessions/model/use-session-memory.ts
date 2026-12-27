import { useCallback, useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import { useSessionSummaryStatus } from './use-session-summary-status.js'

export type SessionMemorySnapshot = Awaited<ReturnType<StudioApi['agentSessions']['memory']>>
export type SessionSummaryPolicy = SessionMemorySnapshot['policy']

export function useSessionMemory(api: StudioApi, sessionId: string, branchId?: string) {
  const queryClient = useQueryClient()
  const queryKey = ['session-memory', sessionId, branchId ?? ''] as const
  const { status, error: statusError } = useSessionSummaryStatus(api, sessionId)

  const query = useQuery({
    queryKey,
    queryFn: () => api.agentSessions.memory({ agentSessionId: sessionId, branchId }),
    retry: false,
  })

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey })
  }, [queryClient, sessionId, branchId])

  const lastStatusKeyRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    const statusKey = `${status.taskId ?? ''}:${status.state}:${status.summaryEntryId ?? ''}`
    if (lastStatusKeyRef.current === undefined) {
      lastStatusKeyRef.current = statusKey
      return
    }
    if (lastStatusKeyRef.current !== statusKey) {
      lastStatusKeyRef.current = statusKey
      void refresh()
    }
  }, [refresh, status.taskId, status.state, status.summaryEntryId])

  const updateSummary = useCallback(async (input: {
    expectedSummaryId: string
    expectedEntryCount: number
    content: string
  }) => {
    await api.agentSessions.updateSummary({
      agentSessionId: sessionId,
      branchId,
      ...input,
    })
    await refresh()
  }, [api, sessionId, branchId, refresh])

  const updatePolicy = useCallback(async (summaryPolicy: SessionSummaryPolicy) => {
    await api.agentSessions.update({ agentSessionId: sessionId, summaryPolicy })
    await refresh()
  }, [api, sessionId, refresh])

  const summarize = useCallback(async () => {
    await api.agentSessions.summarize({ agentSessionId: sessionId, branchId })
    await refresh()
  }, [api, sessionId, branchId, refresh])

  const cancelSummary = useCallback(async () => {
    await api.agentSessions.cancelSummary(sessionId)
    await refresh()
  }, [api, sessionId, refresh])

  return {
    memory: query.data,
    loadError: query.error instanceof Error ? query.error.message : query.error ? String(query.error) : undefined,
    status,
    statusError,
    refresh,
    updateSummary,
    updatePolicy,
    summarize,
    cancelSummary,
  }
}
