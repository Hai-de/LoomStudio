import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { StudioApi } from '../../../shared/api/studio-api.js'

export type CardResourceDirectoryApi = Pick<
  StudioApi,
  'cards' | 'textTransforms' | 'loomScripts' | 'states' | 'extensions' | 'extensionRuntime' | 'portableExtensionPayloads'
>

export function useCardResourceDirectoryData(api: CardResourceDirectoryApi, endpoint: string, cardId: string) {
  const queryClient = useQueryClient()
  const card = useQuery({ queryKey: ['card-resource-directory', endpoint, cardId, 'card'], queryFn: () => api.cards.get(cardId) })
  const rules = useQuery({ queryKey: ['card-resource-directory', endpoint, cardId, 'rules'], queryFn: () => api.textTransforms.listRules({ kind: 'card', cardId }) })
  const scripts = useQuery({ queryKey: ['card-resource-directory', endpoint, cardId, 'scripts'], queryFn: () => api.loomScripts.list({ kind: 'card', cardId }) })
  const extensions = useQuery({ queryKey: ['card-resource-directory', endpoint, cardId, 'extensions'], queryFn: () => api.extensions.list({ kind: 'card', cardId }) })
  const current = card.data?.card
  const payloadIds = current?.portableExtensionPayloadIds ?? []
  const payloads = useQuery({
    queryKey: ['card-resource-directory', endpoint, cardId, 'payloads', payloadIds],
    queryFn: async () => Promise.all(payloadIds.map(id => api.portableExtensionPayloads.get(id).then(result => result.payload))),
    enabled: payloadIds.length > 0,
  })

  const invalidateCard = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['card-resource-directory', endpoint, cardId, 'card'] }),
      queryClient.invalidateQueries({ queryKey: ['character-browser', endpoint, cardId] }),
    ])
  }, [queryClient, endpoint, cardId])

  const invalidateScriptsAndRules = useCallback(async () => {
    await Promise.all(
      ['scripts', 'rules'].map(kind =>
        queryClient.invalidateQueries({ queryKey: ['card-resource-directory', endpoint, cardId, kind] }),
      ),
    )
  }, [queryClient, endpoint, cardId])

  const updateCard = useCallback(async (patch: Omit<Parameters<StudioApi['cards']['update']>[0], 'cardId'>) => {
    const result = await api.cards.update({ cardId, ...patch })
    await invalidateCard()
    return result
  }, [api, cardId, invalidateCard])

  return {
    card,
    rules,
    scripts,
    extensions,
    payloads,
    current,
    invalidateCard,
    invalidateScriptsAndRules,
    updateCard,
  }
}

export function useCardScriptSource(
  api: StudioApi['loomScripts'],
  endpoint: string,
  scriptId: string,
  scriptVersion: number,
) {
  const exported = useQuery({
    queryKey: ['card-script-source', endpoint, scriptId, scriptVersion],
    queryFn: () => api.export(scriptId),
  })

  const updateScript = useCallback(async (input: { fileName: string; source: string }) => {
    return api.update({
      scriptDocumentId: scriptId,
      fileName: input.fileName,
      source: input.source,
    })
  }, [api, scriptId])

  return { exported, updateScript }
}
