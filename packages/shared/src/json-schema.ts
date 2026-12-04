import type { JsonObject, JsonValue } from './index.js'

export type JsonSchemaValidationIssueCode =
  | 'schema.invalid'
  | 'schema.unsupported_keyword'
  | 'schema.type'
  | 'schema.enum'
  | 'schema.required'
  | 'schema.additional_property'

export type JsonSchemaValidationIssue = {
  path: string
  code: JsonSchemaValidationIssueCode
  message: string
}

/**
 * Validates the bounded JSON Schema subset shared by Agent Tools and Extension Hooks.
 * The caller owns provider-specific schema compilation; this function intentionally
 * does not execute or compile author-provided schema objects.
 */
export function validateJsonSchemaSubset(
  value: JsonValue,
  schema: JsonObject,
  options: { path?: string } = {},
): JsonSchemaValidationIssue[] {
  const path = options.path ?? '$'
  const issues: JsonSchemaValidationIssue[] = []
  validate(value, schema, path, issues)
  return issues
}

function validate(
  value: JsonValue,
  schema: JsonObject,
  path: string,
  issues: JsonSchemaValidationIssue[],
): void {
  const schemaType = schema.type
  if (typeof schemaType === 'string' && !matchesSchemaType(value, schemaType)) {
    issues.push({
      path,
      code: 'schema.type',
      message: `Expected ${schemaType}`,
    })
    return
  }

  const enumValues = schema.enum
  if (Array.isArray(enumValues) && !enumValues.some(candidate => jsonEquals(candidate, value))) {
    issues.push({
      path,
      code: 'schema.enum',
      message: 'Value is not included in the allowed enum',
    })
  }

  if (!isJsonObject(value)) return

  const properties = schema.properties
  if (properties !== undefined && !isJsonObject(properties)) return

  const required = schema.required
  if (Array.isArray(required)) {
    for (const key of required) {
      if (typeof key === 'string' && value[key] === undefined) {
        issues.push({
          path: `${path}.${key}`,
          code: 'schema.required',
          message: `Required property is missing: ${key}`,
        })
      }
    }
  }

  if (isJsonObject(properties)) {
    for (const [key, propertySchema] of Object.entries(properties)) {
      const propertyValue = value[key]
      if (propertyValue !== undefined && isJsonObject(propertySchema)) {
        validate(propertyValue, propertySchema, `${path}.${key}`, issues)
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          issues.push({
            path: `${path}.${key}`,
            code: 'schema.additional_property',
            message: `Additional property is not allowed: ${key}`,
          })
        }
      }
    }
  }
}

function matchesSchemaType(value: JsonValue, type: string): boolean {
  if (type === 'object') return isJsonObject(value)
  if (type === 'array') return Array.isArray(value)
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') return typeof value === 'number'
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'null') return value === null
  return true
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonEquals(left: JsonValue, right: JsonValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}
