import type { JsonValue } from '@loom-studio/shared'

export type ExtensionHistorySource =
  | { kind: 'narrative'; timelineId: string; branchId: string }
  | { kind: 'agent-session'; sessionId: string; headEntryId?: string }

export type ExtensionHistoryPhase = 'classify' | 'prompt' | 'display'

export type ExtensionHistoryProjectInput = {
  source: ExtensionHistorySource
  phase: ExtensionHistoryPhase
}

export type ExtensionHistoryExtractInput = {
  source: ExtensionHistorySource
  phase?: ExtensionHistoryPhase
  extractorId: string
}

/** Read-only History projection/extraction API shared by Server, Client, and Worker runtimes. */
export type ExtensionHistoryApi = {
  project(input: ExtensionHistoryProjectInput): Promise<JsonValue>
  extract(input: ExtensionHistoryExtractInput): Promise<JsonValue>
}
