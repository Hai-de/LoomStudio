import { ValidationCliError } from './errors.js'
import type { StudioRpcClient } from './studio-client.js'

export type DebugControlAction = 'status' | 'pause' | 'step' | 'resume' | 'abort' | 'list'

export async function runDebugControl(
  client: StudioRpcClient,
  action: DebugControlAction,
  debugRunId?: string,
  options?: { reason?: string },
): Promise<unknown> {
  if (action === 'list') {
    return client.fakeDebug.listExecutions()
  }
  if (!debugRunId || !debugRunId.trim()) {
    throw new ValidationCliError(`debug ${action} requires <debugRunId>`, 'debug.missing_run_id')
  }
  const id = debugRunId.trim()
  switch (action) {
    case 'status':
      return client.fakeDebug.getExecution({ debugRunId: id })
    case 'pause':
      return client.fakeDebug.pause({ debugRunId: id })
    case 'step':
      return client.fakeDebug.step({ debugRunId: id })
    case 'resume':
      return client.fakeDebug.resume({ debugRunId: id })
    case 'abort':
      return client.fakeDebug.abort({ debugRunId: id, ...(options?.reason ? { reason: options.reason } : {}) })
  }
}
