import { readLogQuery, type LogQuery } from '@loom-studio/logging'
import { z } from 'zod'
import { retainAiGatewayRun, requireAiGatewayRun } from './ai-operations.js'
import { jsonInput, serviceProcedure as procedure, t } from './context.js'

const confirmedContent = z.object({ packageId: z.string(), digest: z.string() })

export const officialRouter = t.router({
  listContent: procedure.query(({ ctx }) => {
    if (!ctx.services.officialContent) throw new Error('Official content unavailable')
    return ctx.services.officialContent.listContent()
  }),
  installContent: procedure.input(confirmedContent).mutation(({ ctx, input }) => {
    if (!ctx.services.officialContent) throw new Error('Official content unavailable')
    return ctx.services.officialContent.installContent(input, ctx.request)
  }),
  exportContent: procedure.input(confirmedContent).query(({ ctx, input }) => {
    if (!ctx.services.officialContent) throw new Error('Official content unavailable')
    return ctx.services.officialContent.exportContent(input)
  }),
})
export const settingsRouter = t.router({
  network: t.router({
    get: procedure.query(({ ctx }) => {
      if (!ctx.services.networkSettings) throw new Error('Network settings unavailable')
      return ctx.services.networkSettings.get()
    }),
    update: procedure.input(z.object({ proxyMode: z.enum(['system', 'direct', 'manual']), proxyUrl: z.string().optional() })).mutation(({ ctx, input }) => {
      if (!ctx.services.networkSettings) throw new Error('Network settings unavailable')
      return ctx.services.networkSettings.update(input)
    }),
  }),
  backup: t.router({
    get: procedure.query(({ ctx }) => {
      if (!ctx.services.backupService) throw new Error('Backup settings unavailable')
      return ctx.services.backupService.getSettings()
    }),
    update: procedure.input(z.object({
      enabled: z.boolean().optional(),
      retentionDays: z.number().int().min(1).max(365).optional(),
      backupDirectory: z.string().optional(),
    })).mutation(({ ctx, input }) => {
      if (!ctx.services.backupService) throw new Error('Backup settings unavailable')
      return ctx.services.backupService.updateSettings(input)
    }),
  }),
  developerBridge: t.router({
    get: procedure.query(({ ctx }) => {
      if (!ctx.services.developerBridgeSettings) throw new Error('Developer bridge settings unavailable')
      if (ctx.request.clientId?.startsWith('dev-bridge:')) {
        throw new Error('Developer bridge settings are only accessible from the LoomStudio UI')
      }
      return ctx.services.developerBridgeSettings.get()
    }),
    update: procedure.input(z.object({
      enabled: z.boolean().optional(),
      regenerateToken: z.boolean().optional(),
    })).mutation(({ ctx, input }) => {
      if (!ctx.services.developerBridgeSettings) throw new Error('Developer bridge settings unavailable')
      if (ctx.request.clientId?.startsWith('dev-bridge:')) {
        throw new Error('Developer bridge settings can only be changed from the LoomStudio UI')
      }
      return ctx.services.developerBridgeSettings.update(input)
    }),
  }),
})
export const logsRouter = t.router({
  list: procedure.input(jsonInput((params): LogQuery => readLogQuery(params))).query(({ ctx, input }) => {
    if (!ctx.services.logs) throw new Error('Logs unavailable')
    return ctx.services.logs.query(input)
  }),
  history: procedure.input(jsonInput((params): LogQuery => readLogQuery(params))).query(({ ctx, input }) => {
    if (!ctx.services.logHistory) throw new Error('History logs are not available')
    if (!input.since || !input.until) throw new Error('History queries require since and until')
    return ctx.services.logHistory.query({ ...input, since: input.since, until: input.until }, ctx.request.abortSignal)
  }),
})

const aiProcedure = procedure.use(({ ctx, next }) => {
  const registry = ctx.services.aiCapabilities ?? ctx.services.applicationRuntime.extensionPorts.aiCapabilities
  const gateway = ctx.services.aiGateway ?? ctx.services.applicationRuntime.extensionPorts.aiGateway
  if (!registry || !gateway) throw new Error('AI Gateway unavailable')
  return next({ ctx: { ...ctx, ai: { registry, gateway } } })
})
const aiInput = z.object({ profileId: z.string(), input: z.json() })
const runInput = z.object({ runId: z.string() })
export const aiRouter = t.router({
  providers: t.router({ list: aiProcedure.query(({ ctx }) => ({ providers: ctx.ai.registry.list() })) }),
  invoke: aiProcedure.input(aiInput).mutation(({ ctx, input }) => ctx.ai.gateway.invoke({
    ...input,
    ...(ctx.request.abortSignal ? { signal: ctx.request.abortSignal } : {}),
    caller: { kind: 'studio-client', ...(ctx.request.clientId ? { id: ctx.request.clientId } : {}) },
    context: {
      ...(ctx.request.correlationId ? { correlationId: ctx.request.correlationId } : {}),
      ...(ctx.request.callId ? { callId: ctx.request.callId } : {}),
      ...(ctx.request.parentCallId ? { parentCallId: ctx.request.parentCallId } : {}),
    },
  })),
  run: t.router({
    create: aiProcedure.input(aiInput).mutation(({ ctx, input }) => {
      const run = ctx.ai.gateway.createRun({
        ...input,
        caller: { kind: 'studio-client', ...(ctx.request.clientId ? { id: ctx.request.clientId } : {}) },
        context: {
          ...(ctx.request.correlationId ? { correlationId: ctx.request.correlationId } : {}),
          ...(ctx.request.callId ? { callId: ctx.request.callId } : {}),
          ...(ctx.request.parentCallId ? { parentCallId: ctx.request.parentCallId } : {}),
        },
      })
      retainAiGatewayRun(ctx.ai.gateway, run)
      return { runId: run.id }
    }),
    subscribe: aiProcedure.input(runInput.extend({ cursor: z.number().int().nonnegative().optional() })).query(({ ctx, input }) => {
      const run = requireAiGatewayRun(ctx.ai.gateway, input.runId)
      return { ...run.readEvents(input.cursor ?? 0), state: run.getState() }
    }),
    cancel: aiProcedure.input(runInput.extend({ reason: z.string().optional() })).mutation(({ ctx, input }) => {
      const run = requireAiGatewayRun(ctx.ai.gateway, input.runId)
      run.cancel(input.reason)
      return { runId: run.id, state: run.getState() }
    }),
    state: aiProcedure.input(runInput).query(({ ctx, input }) => {
      const run = requireAiGatewayRun(ctx.ai.gateway, input.runId)
      return { runId: run.id, state: run.getState() }
    }),
  }),
  fakeDebug: t.router({
    registerScenario: procedure.input(z.object({
      id: z.string().min(1),
      version: z.number().int().optional(),
      description: z.string().optional(),
      steps: z.array(z.json()).min(1),
    })).mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.registerScenario(
      input as import('@loom-studio/ai-gateway').FakeScenarioDefinition,
    )),
    unregisterScenario: procedure.input(z.object({ scenarioId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ({ removed: ctx.services.applicationRuntime.extensionPorts.fakeDebug.unregisterScenario(input.scenarioId) })),
    listScenarios: procedure.query(({ ctx }) => ({
      scenarios: ctx.services.applicationRuntime.extensionPorts.fakeDebug.listScenarios(),
    })),
    bindExecution: procedure.input(z.object({
      debugRunId: z.string().min(1).optional(),
      scenarioId: z.string().min(1),
      sessionId: z.string().min(1).optional(),
      runId: z.string().min(1).optional(),
      timelineId: z.string().min(1).optional(),
    })).mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.bindExecution(input)),
    getExecution: procedure.input(z.object({ debugRunId: z.string().min(1) }))
      .query(({ ctx, input }) => ({ execution: ctx.services.applicationRuntime.extensionPorts.fakeDebug.getExecution(input.debugRunId) ?? null })),
    listExecutions: procedure.query(({ ctx }) => ({
      executions: ctx.services.applicationRuntime.extensionPorts.fakeDebug.listExecutions(),
    })),
    pause: procedure.input(z.object({ debugRunId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.pause(input.debugRunId)),
    resume: procedure.input(z.object({ debugRunId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.resume(input.debugRunId)),
    step: procedure.input(z.object({ debugRunId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.step(input.debugRunId)),
    abort: procedure.input(z.object({ debugRunId: z.string().min(1), reason: z.string().optional() }))
      .mutation(({ ctx, input }) => ctx.services.applicationRuntime.extensionPorts.fakeDebug.abort(input.debugRunId, input.reason)),
    disposeExecution: procedure.input(z.object({ debugRunId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ({ disposed: ctx.services.applicationRuntime.extensionPorts.fakeDebug.disposeExecution(input.debugRunId) })),
  }),
})
