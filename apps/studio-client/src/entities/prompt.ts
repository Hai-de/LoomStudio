import type { ChatMessage } from './agent.js'

export type ProviderMessage = ChatMessage

export type PromptProjection = {
  zones?: PromptProjectionZone[]
  messages: ProviderMessage[]
  messageBlocks?: Array<{
    role: ProviderMessage['role']
    content: string
    messageBlockId?: string
    fragmentIds: string[]
    native?: boolean
  }>
}

type PromptProjectionZone = {
  zoneId: string
  displayName: string
  slots: Array<{
    slotKey: string
    orderSource: 'rank' | 'slotOrderHint' | 'sourceTreeFallback'
    fragments: Array<{
      id: string
      content: string
      source: {
        kind: string
        sourceId: string
        sourceNodeId: string
      }
      projection: {
        zoneId?: string
        lifecycle: string
      }
    }>
  }>
}
