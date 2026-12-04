import { validateJsonSchemaSubset } from '@loom-studio/shared'
import { describe, expect, it } from 'vitest'

describe('validateJsonSchemaSubset', () => {
  it('reports type, required and additional property issues with JSON paths', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        count: { type: 'integer' },
      },
      required: ['name'],
      additionalProperties: false,
    }
    const issues = validateJsonSchemaSubset({ count: 1.5, extra: true }, schema, { path: 'payload' })

    expect(issues.map(issue => [issue.code, issue.path])).toEqual([
      ['schema.required', 'payload.name'],
      ['schema.type', 'payload.count'],
      ['schema.additional_property', 'payload.extra'],
    ])
  })

  it('stops descending after a top-level type mismatch', () => {
    const issues = validateJsonSchemaSubset('not-an-object', {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
    })
    expect(issues).toEqual([{ code: 'schema.type', path: '$', message: 'Expected object' }])
  })

  it('checks enums with JSON equality', () => {
    expect(validateJsonSchemaSubset('other', { enum: ['ok', 'accepted'] })).toMatchObject([
      { code: 'schema.enum', path: '$' },
    ])
    expect(validateJsonSchemaSubset({ value: 1 }, { enum: [{ value: 1 }] })).toEqual([])
  })
})
