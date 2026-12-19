import { parseDocument, stringify } from 'yaml'
import {
  compileSimpleStateToCardConfig,
  decompileSchemaToSimpleRule,
  type JsonObject,
  type JsonValue,
  type SimpleStateRuleValue,
  type StateComponentTemplate,
  type StateEntityId,
  type StateEntityType,
  type TimelineStateBinding,
} from '@loom-studio/shared'

export type CompiledSimpleStateYaml = {
  stateTemplates: StateComponentTemplate[]
  timelineStateBindings: TimelineStateBinding[]
  entityTypes?: StateEntityType[]
  entities?: StateEntityId[]
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validateSimpleRuleValue(value: unknown, path: string): SimpleStateRuleValue {
  if (typeof value === 'string') return value
  if (isPlainObject(value)) {
    const out: Record<string, SimpleStateRuleValue> = {}
    for (const [key, child] of Object.entries(value)) {
      out[key] = validateSimpleRuleValue(child, `${path}.${key}`)
    }
    return out
  }
  fail(path, 'State rule must be a string expression or nested object')
}

/**
 * Parse and compile a lightweight `state.yaml` authoring file (`initial` + optional `rules`
 * + optional `entities`) into standard Loom StateContribution fields.
 */
export function parseSimpleStateYaml(text: string, path = 'state.yaml'): CompiledSimpleStateYaml {
  const document = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (document.errors.length || document.warnings.length) {
    fail(path, [...document.errors, ...document.warnings].map(issue => issue.message).join('; '))
  }
  let parsed: unknown
  try {
    parsed = document.toJS({ maxAliasCount: 0 })
  } catch (error) {
    fail(path, String(error))
  }
  if (!isPlainObject(parsed)) fail(path, 'Expected a YAML object with an "initial" section')

  for (const key of Object.keys(parsed)) {
    if (key !== 'initial' && key !== 'rules' && key !== 'entities') {
      fail(path, `Unsupported top-level key "${key}" in state.yaml (expected initial, rules, entities)`)
    }
  }

  if (!isPlainObject(parsed.initial)) {
    fail(`${path}/initial`, '"initial" must be a YAML object mapping variable keys to initial values')
  }
  const initial = parsed.initial as JsonObject

  let rules: Record<string, SimpleStateRuleValue> | undefined
  if (parsed.rules !== undefined) {
    if (!isPlainObject(parsed.rules)) fail(`${path}/rules`, '"rules" must be a YAML object')
    rules = {}
    for (const [key, value] of Object.entries(parsed.rules)) {
      const rootKey = key.split('.')[0]?.trim()
      if (!rootKey || !Object.hasOwn(initial, rootKey)) {
        fail(`${path}/rules/${key}`, `Rule targets "${rootKey || key}" which is not declared in "initial"`)
      }
      rules[key] = validateSimpleRuleValue(value, `${path}/rules/${key}`)
    }
  }

  let compiled: { stateTemplates: StateComponentTemplate[]; timelineStateBindings: TimelineStateBinding[] }
  try {
    compiled = compileSimpleStateToCardConfig({ initial, rules })
  } catch (error) {
    fail(path, error instanceof Error ? error.message : String(error))
  }

  let entityTypes: StateEntityType[] | undefined
  let entities: StateEntityId[] | undefined

  if (parsed.entities !== undefined) {
    if (!isPlainObject(parsed.entities)) fail(`${path}/entities`, '"entities" must be a YAML object')
    for (const key of Object.keys(parsed.entities)) {
      if (key !== 'types' && key !== 'instances') {
        fail(`${path}/entities`, `Unsupported key "${key}" in entities (expected types, instances)`)
      }
    }
    const typeIds = new Set<string>()
    if (parsed.entities.types !== undefined) {
      if (!isPlainObject(parsed.entities.types)) fail(`${path}/entities/types`, '"types" must be a YAML object mapping typeId to collectionPath')
      entityTypes = Object.entries(parsed.entities.types).map(([rawId, collectionPath]) => {
        const id = rawId.trim()
        if (!id) fail(`${path}/entities/types`, 'Entity type id must be non-empty')
        if (typeof collectionPath !== 'string' || !collectionPath.trim()) {
          fail(`${path}/entities/types/${id}`, 'Entity type collectionPath must be a non-empty string')
        }
        typeIds.add(id)
        return { id, label: id, collectionPath: collectionPath.trim() }
      })
    }
    if (parsed.entities.instances !== undefined) {
      if (!isPlainObject(parsed.entities.instances)) fail(`${path}/entities/instances`, '"instances" must be a YAML object mapping typeId to entity ID arrays')
      entities = []
      const seenEntityKeys = new Set<string>()
      for (const [rawTypeId, ids] of Object.entries(parsed.entities.instances)) {
        const typeId = rawTypeId.trim()
        if (!typeId || !typeIds.has(typeId)) {
          fail(`${path}/entities/instances/${rawTypeId}`, `Entity type "${rawTypeId}" is not declared in entities.types`)
        }
        if (!Array.isArray(ids)) {
          fail(`${path}/entities/instances/${typeId}`, 'Entity instances must be an array of string IDs')
        }
        for (const rawId of ids) {
          if (typeof rawId !== 'string' || !rawId.trim()) {
            fail(`${path}/entities/instances/${typeId}`, 'Entity instance id must be a non-empty string')
          }
          const id = rawId.trim()
          const key = `${typeId}:${id}`
          if (seenEntityKeys.has(key)) {
            fail(`${path}/entities/instances/${typeId}`, `Duplicate entity instance id "${id}"`)
          }
          seenEntityKeys.add(key)
          entities.push({ typeId, entityId: id })
        }
      }
    }
  }

  return {
    ...compiled,
    ...(entityTypes && entityTypes.length > 0 ? { entityTypes } : {}),
    ...(entities && entities.length > 0 ? { entities } : {}),
  }
}

/**
 * Format standard Loom state templates, direct timeline bindings, and optional entity declarations
 * back into a concise, human-editable `state.yaml` document.
 */
export function formatSimpleStateYaml(config: {
  stateTemplates?: StateComponentTemplate[]
  timelineStateBindings?: TimelineStateBinding[]
  entityTypes?: StateEntityType[]
  entities?: StateEntityId[]
}): string {
  const templateByKey = new Map<string, StateComponentTemplate>()
  for (const template of config.stateTemplates ?? []) {
    templateByKey.set(`${template.id}@${template.templateVersion}`, template)
  }

  const initial: Record<string, JsonValue> = {}
  const rules: Record<string, SimpleStateRuleValue> = {}

  for (const binding of config.timelineStateBindings ?? []) {
    const template = binding.templateId
      ? templateByKey.get(`${binding.templateId}@${binding.templateVersion ?? 1}`)
      : undefined
    const value: JsonValue = isPlainObject(template?.initial) && isPlainObject(binding.initial)
      ? { ...(template.initial as JsonObject), ...(binding.initial as JsonObject) }
      : binding.initial !== undefined
        ? binding.initial
        : (template?.initial ?? null)
    initial[binding.path] = structuredClone(value)
    if (template?.schema && Object.keys(template.schema).length > 0) {
      const rule = decompileSchemaToSimpleRule(template.schema)
      if (rule !== 'any') rules[binding.path] = rule
    }
  }

  const output: Record<string, unknown> = { initial }
  if (Object.keys(rules).length > 0) output.rules = rules

  const types = config.entityTypes ?? []
  const instances = config.entities ?? []
  if (types.length > 0 || instances.length > 0) {
    const entitiesBlock: Record<string, unknown> = {}
    if (types.length > 0) {
      entitiesBlock.types = Object.fromEntries(types.map(type => [type.id, type.collectionPath]))
    }
    if (instances.length > 0) {
      const grouped: Record<string, string[]> = {}
      for (const entity of instances) {
        ;(grouped[entity.typeId] ??= []).push(entity.entityId)
      }
      entitiesBlock.instances = grouped
    }
    output.entities = entitiesBlock
  }

  return stringify(output)
}
