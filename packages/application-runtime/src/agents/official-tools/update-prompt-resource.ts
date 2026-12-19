import type { JsonObject } from '@loom-studio/shared'
import type { PromptResourceMutation } from '../../data/index.js'
import type { ToolDefinition, ToolRuntimeRegistration } from '../tool-registry.js'

export const officialUpdatePromptResourceTool: ToolDefinition = {
  id: 'official/update_prompt_resource',
  owner: { namespace: 'official' },
  name: 'update_prompt_resource',
  description: 'Apply mutations to one Workspace Prompt Resource.',
  input: {
    kind: 'structured',
    schema: {
      type: 'object',
      properties: {
        resourceId: { type: 'string', minLength: 1 },
        expectedVersion: { type: 'integer', minimum: 1 },
        mutations: { type: 'array', minItems: 1 },
      },
      required: ['resourceId', 'mutations'],
      additionalProperties: false,
    } satisfies JsonObject,
  },
}

export const officialUpdatePromptResourceRegistration: ToolRuntimeRegistration = {
  toolId: officialUpdatePromptResourceTool.id,
  execute: async ({ invocation, scope, signal }) => {
    if (!scope?.workspaceResourceAccess || !scope.mutatePromptResource) throw new Error('Workspace Prompt Resource mutation is unavailable')
    const resourceId = String(invocation.arguments?.resourceId ?? '')
    const mutations = invocation.arguments?.mutations
    if (!resourceId || !Array.isArray(mutations) || mutations.length === 0) {
      throw new Error('Prompt Resource update requires resourceId and mutations')
    }
    if (scope.approveMutation) {
      const decision = await scope.approveMutation({
        action: 'patch',
        kind: 'prompt-resource',
        path: `/resources/${resourceId}`,
        before: '',
        after: JSON.stringify(mutations),
      }, signal)
      if (decision.decision !== 'allow') {
        return {
          invocationId: invocation.id,
          toolId: invocation.toolId,
          status: 'denied',
          content: [],
          error: {
            code: 'tool.approval_denied',
            message: decision.reason ?? 'Prompt Resource update was denied by approval policy.',
          },
        }
      }
    }
    const result = await scope.mutatePromptResource({
      resourceId,
      mutations: mutations as unknown as PromptResourceMutation[],
    })
    return {
      invocationId: invocation.id, toolId: invocation.toolId, status: 'completed',
      content: [{ type: 'json', value: result }],
    }
  },
}
