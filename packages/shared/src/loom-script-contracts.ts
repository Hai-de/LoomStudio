import { z } from 'zod'

export * from './loom-script-metadata.js'
import { loomScriptSettingsSchema, rendererUsagesSchema, textRuleUsagesSchema } from './loom-script-metadata.js'

export const loomScriptMountTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('card'), cardId: z.string() }),
  z.strictObject({ kind: z.literal('preset'), presetId: z.string() }),
  z.strictObject({ kind: z.literal('user') }),
])
export const loomScriptOwnerSchema = z.union([
  loomScriptMountTargetSchema,
  z.strictObject({ kind: z.literal('extension'),
    packageId: z.string().refine(value => value.trim().length > 0),
    installationId: z.string().refine(value => value.trim().length > 0),
  }),
])
export type LoomScriptMountTarget = z.infer<typeof loomScriptMountTargetSchema>
export type LoomScriptOwner = z.infer<typeof loomScriptOwnerSchema>

export const loomScriptMountSchema = z.object({
  id: z.string(), version: z.number(), target: loomScriptMountTargetSchema,
  scriptDocumentId: z.string(), enabled: z.boolean(), orderIndex: z.number(),
  grantedCapabilities: z.array(z.string()),
  adoptedSourceDigest: z.string().optional(),
  ruleUsage: textRuleUsagesSchema.optional(),
  rendererUsage: rendererUsagesSchema.optional(),
  settings: loomScriptSettingsSchema.optional(), adoptedSettings: loomScriptSettingsSchema.optional(),
  runtimeRevision: z.number().int().nonnegative(),
  origin: z.record(z.string(), z.json()), createdAt: z.string(), updatedAt: z.string(),
}).superRefine((mount, ctx) => {
  if (!mount.enabled) return
  if (mount.adoptedSettings === undefined) {
    ctx.addIssue({ code: 'custom', path: ['adoptedSettings'], message: 'Enabled Script mounts require an adoption snapshot' })
  }
})
export type LoomScriptMount = z.infer<typeof loomScriptMountSchema>
export const initialLoomScriptMountInputSchema = z.strictObject({
  target: loomScriptMountTargetSchema, orderIndex: z.number().optional(),
})
export type InitialLoomScriptMountInput = z.infer<typeof initialLoomScriptMountInputSchema>
export const createLoomScriptMountInputSchema = z.strictObject({
  target: loomScriptMountTargetSchema, scriptDocumentId: z.string(), orderIndex: z.number(),
  origin: z.record(z.string(), z.json()).optional(),
})
export const updateLoomScriptMountInputSchema = z.strictObject({
  mountId: z.string(), expectedVersion: z.number().optional(), enabled: z.boolean(), orderIndex: z.number(),
  grantedCapabilities: z.array(z.string()),
  ruleUsage: textRuleUsagesSchema.optional(),
  rendererUsage: rendererUsagesSchema.optional(),
  settings: loomScriptSettingsSchema.optional(),
})
export const listLoomScriptMountsInputSchema = z.strictObject({
  target: loomScriptMountTargetSchema.optional(), scriptDocumentId: z.string().optional(),
})
export type CreateLoomScriptMountInput = z.infer<typeof createLoomScriptMountInputSchema>
export type UpdateLoomScriptMountInput = z.infer<typeof updateLoomScriptMountInputSchema>
export type ListLoomScriptMountsInput = z.infer<typeof listLoomScriptMountsInputSchema>
export type MutateLoomScriptMountResult = { mount: LoomScriptMount; mutation: { changesetId: string } }
export type ListLoomScriptMountsResult = { mounts: LoomScriptMount[] }
