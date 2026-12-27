import type { JsonObject } from '@loom-studio/shared'
import type { PromptResourceMutation } from '../../data/index.js'
import type { ToolDefinition, ToolRuntimeRegistration } from '../tool-registry.js'

export const officialUpdatePromptResourceTool: ToolDefinition = {
  id: 'official/update_prompt_resource',
  owner: { namespace: 'official' },
  name: 'update_prompt_resource',
  description: 'Apply structured mutations to one Workspace Prompt Resource.',
  input: {
    kind: 'structured',
    schema: {
      type: 'object',
      properties: {
        resourceId: {
          type: 'string',
          minLength: 1,
          description: 'Target Prompt Resource ID.',
        },
        mutations: {
          type: 'array',
          minItems: 1,
          description: 'Ordered list of Prompt Resource mutations.',
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['node.create', 'node.update', 'node.move', 'node.delete', 'resource.update', 'tree.replace'],
                description: 'Mutation kind.',
              },
              nodeId: { type: 'string', description: 'Target node ID (for node.update, node.move, node.delete).' },
              parentId: { type: 'string', description: 'Parent node ID (for node.create, node.move).' },
              orderIndex: { type: 'integer', minimum: 0, description: 'Zero-based insertion index (for node.move).' },
              node: { type: 'object', description: 'Node draft object (for node.create).' },
              patch: { type: 'object', description: 'Fields to update (for node.update or resource.update).' },
              rootNode: { type: 'object', description: 'Replacement root tree node (for tree.replace).' },
            },
            required: ['kind'],
          },
        },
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
      let before = ''
      try {
        const existing = await scope.promptResources?.getResource(resourceId)
        if (existing) {
          before = JSON.stringify({
            id: existing.id,
            label: existing.label,
            version: existing.version,
            rootNode: existing.rootNode,
          }, null, 2)
        }
      } catch {
        before = ''
      }
      const decision = await scope.approveMutation({
        action: 'patch',
        kind: 'prompt-resource',
        path: `/resources/${resourceId}`,
        before,
        after: JSON.stringify(mutations, null, 2),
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
