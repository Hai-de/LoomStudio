import { useQuery } from '@tanstack/react-query'
import type { StudioApi } from '../../../shared/api/studio-api.js'

export function useMemoryOwner(api: StudioApi, endpoint: string, timelineId?: string) {
  const timelineQuery = useQuery({
    queryKey: ['memory-timeline-owner', endpoint, timelineId],
    queryFn: () => api.narratives.get(timelineId!),
    enabled: Boolean(timelineId),
    retry: false,
  })
  const timeline = timelineQuery.data?.timeline
  const cardId = timeline?.createdFrom?.cardId
  const cardQuery = useQuery({
    queryKey: ['memory-card-owner', endpoint, cardId],
    queryFn: () => api.cards.get(cardId!),
    enabled: Boolean(cardId),
    retry: false,
  })
  return {
    timelineQuery,
    timeline,
    cardId,
    cardQuery,
    card: cardQuery.data?.card,
  }
}
