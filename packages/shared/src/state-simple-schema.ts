import type { JsonObject } from './index.js'
import type { StateComponentTemplate, TimelineStateBinding } from './state-contribution.js'

export type SimpleStateRuleValue = string | { [key: string]: SimpleStateRuleValue }

export type SimpleStateConfig = {
  initial: JsonObject
  rules?: Record<string, SimpleStateRuleValue>
}

const rawJsonSchemaKeys = new Set(['type', 'properties', 'required', 'items', 'additionalProperties', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength'])
const validJsonSchemaTypes = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRawJsonSchema(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  let hasSchemaKeyword = false
  for (const key of keys) {
    if (rawJsonSchemaKeys.has(key)) {
      hasSchemaKeyword = true
      const v = value[key]
      if (key === 'type') {
        const ok = (typeof v === 'string' && validJsonSchemaTypes.has(v))
          || (Array.isArray(v) && v.length > 0 && v.every(item => typeof item === 'string' && validJsonSchemaTypes.has(item)))
        if (!ok) return false
      } else if (key === 'properties' || key === 'items') {
        if (!isPlainRecord(v)) return false
      } else if (key === 'additionalProperties') {
        if (typeof v !== 'boolean' && !isPlainRecord(v)) return false
      } else if (key === 'required') {
        if (!Array.isArray(v) || !v.every(item => typeof item === 'string')) return false
      } else if (key === 'enum') {
        if (!Array.isArray(v)) return false
      } else if (key === 'minimum' || key === 'maximum' || key === 'minLength' || key === 'maxLength') {
        if (typeof v !== 'number') return false
      }
      continue
    }
    if (key.startsWith('x-') || key.startsWith('$') || key === 'title' || key === 'description') continue
    return false
  }
  return hasSchemaKeyword
}

function parseNumericRange(expr: string): { minimum?: number; maximum?: number } {
  const match = /^\(\s*(-?\d+(?:\.\d+)?)?\s*\.\.\s*(-?\d+(?:\.\d+)?)?\s*\)$/.exec(expr.trim())
  if (!match) throw new Error(`Invalid numeric range in state rule: ${expr}`)
  const result: { minimum?: number; maximum?: number } = {}
  if (match[1] !== undefined) result.minimum = Number(match[1])
  if (match[2] !== undefined) result.maximum = Number(match[2])
  return result
}

function withNullable(schema: JsonObject, nullable: boolean): JsonObject {
  if (!nullable) return schema
  if (Array.isArray(schema.enum)) {
    return schema.enum.includes(null) ? schema : { ...schema, enum: [null, ...schema.enum] }
  }
  if (typeof schema.type === 'string') {
    return { ...schema, type: [schema.type, 'null'] }
  }
  if (Array.isArray(schema.type) && !schema.type.includes('null')) {
    return { ...schema, type: [...schema.type, 'null'] }
  }
  return schema
}

/**
 * Compile a compact author state rule expression (e.g. `int(0..100)`, `string!`, `string[]`,
 * `"警惕 | 平静 | 心动"`, or nested object) into a standard Loom JSON Schema subset object.
 */
export function compileSimpleStateRule(rule: SimpleStateRuleValue): { schema: JsonObject; required: boolean } {
  if (typeof rule === 'string') {
    let raw = rule.trim()
    if (!raw || raw === 'any') return { schema: {}, required: false }

    let required = false
    let nullable = false
    if (raw.endsWith('!')) {
      required = true
      raw = raw.slice(0, -1).trim()
    } else if (raw.endsWith('?')) {
      nullable = true
      raw = raw.slice(0, -1).trim()
    }

    if (raw.includes('|')) {
      const values = raw.split('|').map(part => part.trim()).filter(Boolean)
      if (values.length === 0) throw new Error(`Invalid enum state rule: ${rule}`)
      return { schema: withNullable({ enum: values }, nullable), required }
    }

    if (raw.endsWith('[]')) {
      const itemExpr = raw.slice(0, -2).trim()
      const itemCompiled = compileSimpleStateRule(itemExpr || 'any')
      return {
        schema: withNullable(
          Object.keys(itemCompiled.schema).length > 0
            ? { type: 'array', items: itemCompiled.schema }
            : { type: 'array' },
          nullable,
        ),
        required,
      }
    }

    const rangeMatch = /^(int|integer|number)(\(.*\))?$/.exec(raw)
    if (rangeMatch) {
      const baseType = rangeMatch[1] === 'number' ? 'number' : 'integer'
      const range = rangeMatch[2] ? parseNumericRange(rangeMatch[2]) : {}
      return { schema: withNullable({ type: baseType, ...range }, nullable), required }
    }

    if (raw === 'string') {
      return { schema: withNullable({ type: 'string', ...(required ? { minLength: 1 } : {}) }, nullable), required }
    }
    if (raw === 'boolean' || raw === 'bool') {
      return { schema: withNullable({ type: 'boolean' }, nullable), required }
    }
    if (raw === 'object') {
      return { schema: withNullable({ type: 'object' }, nullable), required }
    }
    if (raw === 'array') {
      return { schema: withNullable({ type: 'array' }, nullable), required }
    }
    throw new Error(`Unsupported compact state rule: ${rule}`)
  }

  if (isPlainRecord(rule)) {
    if (isRawJsonSchema(rule)) {
      return { schema: structuredClone(rule) as JsonObject, required: false }
    }
    const properties: Record<string, JsonObject> = {}
    const requiredKeys: string[] = []
    let wildcardSchema: JsonObject | undefined
    for (const [key, childRule] of Object.entries(rule)) {
      const compiled = compileSimpleStateRule(childRule)
      if (key === '*') {
        wildcardSchema = compiled.schema
        continue
      }
      properties[key] = compiled.schema
      if (compiled.required) requiredKeys.push(key)
    }
    const schema: JsonObject = { type: 'object' }
    if (Object.keys(properties).length > 0) schema.properties = properties
    if (requiredKeys.length > 0) schema.required = requiredKeys
    if (wildcardSchema !== undefined) schema.additionalProperties = wildcardSchema
    return { schema, required: false }
  }

  throw new Error('State rule must be a string expression or object')
}

const unsafeRulePathKeys = new Set(['__proto__', 'constructor', 'prototype'])

function setNestedRule(root: Record<string, SimpleStateRuleValue>, pathSegments: string[], rule: SimpleStateRuleValue): void {
  let current = root
  for (const segment of pathSegments.slice(0, -1)) {
    if (unsafeRulePathKeys.has(segment)) {
      throw new Error(`Unsafe state rule path segment: ${segment}`)
    }
    const existing = Object.hasOwn(current, segment) ? current[segment] : undefined
    if (!isPlainRecord(existing)) {
      const next: Record<string, SimpleStateRuleValue> = {}
      Object.defineProperty(current, segment, { value: next, enumerable: true, writable: true, configurable: true })
      current = next
    } else {
      current = existing as Record<string, SimpleStateRuleValue>
    }
  }
  const leaf = pathSegments.at(-1)!
  if (unsafeRulePathKeys.has(leaf)) {
    throw new Error(`Unsafe state rule path segment: ${leaf}`)
  }
  Object.defineProperty(current, leaf, { value: rule, enumerable: true, writable: true, configurable: true })
}

/**
 * Compile a lightweight card state config (`initial` + optional `rules`) into standard
 * internal `stateTemplates` (v1) + `timelineStateBindings` with zero ECS boilerplate.
 */
export function compileSimpleStateToCardConfig(
  config: SimpleStateConfig,
  options?: { templateIdPrefix?: string },
): {
  stateTemplates: StateComponentTemplate[]
  timelineStateBindings: TimelineStateBinding[]
} {
  const expandedRules: Record<string, SimpleStateRuleValue> = {}
  for (const [key, rule] of Object.entries(config.rules ?? {})) {
    const segments = key.split('.').map(part => part.trim()).filter(Boolean)
    if (segments.length === 0) continue
    setNestedRule(expandedRules, segments, rule)
  }

  const stateTemplates: StateComponentTemplate[] = []
  const timelineStateBindings: TimelineStateBinding[] = []
  const prefix = options?.templateIdPrefix?.trim() || 'card-var'

  for (const [key, initialValue] of Object.entries(config.initial)) {
    const templateId = `${prefix}.${key}`
    const rule = expandedRules[key]
    const schema: JsonObject = rule !== undefined ? compileSimpleStateRule(rule).schema : {}
    stateTemplates.push({
      id: templateId,
      templateVersion: 1,
      label: key,
      schema,
      initial: structuredClone(initialValue),
    })
    timelineStateBindings.push({
      path: key,
      templateId,
      templateVersion: 1,
    })
  }

  return { stateTemplates, timelineStateBindings }
}

/**
 * Best-effort conversion of a standard JSON Schema subset back into a compact author rule
 * for lightweight UI display and Authoring CLI unpack.
 */
export function decompileSchemaToSimpleRule(schema: JsonObject): SimpleStateRuleValue {
  if (!schema || Object.keys(schema).length === 0) return 'any'
  const types = Array.isArray(schema.type) ? schema.type : typeof schema.type === 'string' ? [schema.type] : []
  const nullable = types.includes('null') || (Array.isArray(schema.enum) && schema.enum.includes(null))
  const nonNullTypes = types.filter(t => t !== 'null')
  const suffix = nullable ? '?' : ''

  if (Array.isArray(schema.enum)) {
    const items = schema.enum.filter((item): item is string => typeof item === 'string')
    if (items.length > 0 && items.length === schema.enum.filter(item => item !== null).length) {
      return `${items.join(' | ')}${suffix}`
    }
  }

  if (nonNullTypes.length === 1) {
    const t = nonNullTypes[0]
    if (t === 'integer' || t === 'number') {
      const base = t === 'integer' ? 'int' : 'number'
      const hasMin = typeof schema.minimum === 'number'
      const hasMax = typeof schema.maximum === 'number'
      if (hasMin || hasMax) {
        return `${base}(${hasMin ? schema.minimum : ''}..${hasMax ? schema.maximum : ''})${suffix}`
      }
      return `${base}${suffix}`
    }
    if (t === 'string') {
      if (!nullable && schema.minLength === 1) return 'string!'
      return `string${suffix}`
    }
    if (t === 'boolean') return `boolean${suffix}`
    if (t === 'array') {
      if (isPlainRecord(schema.items)) {
        const inner = decompileSchemaToSimpleRule(schema.items as JsonObject)
        if (typeof inner === 'string' && !inner.includes('|')) return `${inner}[]${suffix}`
      }
      return `array${suffix}`
    }
    if (t === 'object') {
      const properties = isPlainRecord(schema.properties) ? schema.properties as Record<string, JsonObject> : undefined
      const additional = isPlainRecord(schema.additionalProperties) ? schema.additionalProperties as JsonObject : undefined
      if (!properties && !additional) return `object${suffix}`
      const required = new Set(Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : [])
      const out: Record<string, SimpleStateRuleValue> = {}
      if (properties) {
        for (const [k, propSchema] of Object.entries(properties)) {
          const propRule = decompileSchemaToSimpleRule(propSchema)
          out[k] = typeof propRule === 'string' && required.has(k) && !propRule.endsWith('!') && !propRule.endsWith('?')
            ? `${propRule}!`
            : propRule
        }
      }
      if (additional) {
        out['*'] = decompileSchemaToSimpleRule(additional)
      }
      return out
    }
  }

  return structuredClone(schema) as unknown as SimpleStateRuleValue
}
