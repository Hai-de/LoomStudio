import type { JsonObject, JsonValue } from '@loom-studio/shared'

export type ExtensionAgentToolInput = {
  arguments?: JsonObject
  rawInput?: string
  transport?: 'native-function' | 'provider-custom' | 'content'
}

export type ExtensionToolApprovalPreview =
  | {
      kind: 'text'
      title?: string
      language?: string
      content: string
    }
  | {
      kind: 'json'
      title?: string
      value: JsonValue
    }

export type ExtensionToolApprovalRequest = {
  title: string
  message: string
  severity?: 'info' | 'warning' | 'danger'
  preview?: ExtensionToolApprovalPreview
  /** The default is always a one-shot decision; Hosts must not offer persistent code execution approval. */
  allowLabel?: string
  denyLabel?: string
}

export type ExtensionToolApprovalDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason?: string }

export type ExtensionAgentToolApprovalContext = {
  toolId: string
  input: ExtensionAgentToolInput
  signal: AbortSignal
  requestUserApproval(input: ExtensionToolApprovalRequest): Promise<ExtensionToolApprovalDecision>
}

export type ExtensionAgentToolApprovalHandler = (
  context: ExtensionAgentToolApprovalContext,
) => ExtensionToolApprovalDecision | Promise<ExtensionToolApprovalDecision>

export type ExtensionAgentToolRegistrationOptions = {
  approve?: ExtensionAgentToolApprovalHandler
}
