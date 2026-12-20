import { AuthoringCliError, EXIT_CODE, SyncConflictCliError, ValidationCliError } from './errors.js'

export function validateLoopbackEndpoint(value: string): string {
  if (!value || !value.trim()) {
    throw new ValidationCliError('Supply --endpoint for an unbound directory', 'cli.missing_endpoint')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ValidationCliError(`Invalid endpoint URL: ${value}`, 'cli.invalid_endpoint')
  }
  if (
    !['http:', 'https:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== '/'
  ) {
    throw new ValidationCliError('Endpoint must be a loopback HTTP origin (e.g. localhost or 127.0.0.1)', 'cli.invalid_endpoint')
  }
  return url.origin
}

type TrpcResponseEnvelope<T> = {
  result?: { data: T }
  error?: {
    message?: string
    data?: {
      code?: string
      domainCode?: string
      httpStatus?: number
    }
  }
}

export type StudioRpcClient = {
  readonly endpoint: string
  query<T = unknown>(procedurePath: string, input?: unknown): Promise<T>
  mutation<T = unknown>(procedurePath: string, input?: unknown): Promise<T>
  logs: {
    list(input?: Record<string, unknown>): Promise<unknown>
  }
  observations: {
    list(input?: Record<string, unknown>): Promise<unknown>
    get(input: { id: string }): Promise<unknown>
    getBuild(input: { id: string }): Promise<unknown>
    getRequest(input: { id: string }): Promise<unknown>
  }
  application: {
    previewAgentTurn(input: Record<string, unknown>): Promise<unknown>
    invokeAgentTurn(input: Record<string, unknown>): Promise<unknown>
    agentRunCreate(input: Record<string, unknown>): Promise<unknown>
    agentRunState(input: Record<string, unknown>): Promise<unknown>
    agentRunMutationApproval(input: Record<string, unknown>): Promise<unknown>
    agentRunCancel(input: Record<string, unknown>): Promise<unknown>
    createAgentSession(input: Record<string, unknown>): Promise<unknown>
    deleteAgentSession(input: Record<string, unknown>): Promise<unknown>
    getStateSnapshot(input: Record<string, unknown>): Promise<unknown>
    applyStateMutation(input: Record<string, unknown>): Promise<unknown>
    createNarrativeTimeline(input: Record<string, unknown>): Promise<unknown>
    deleteNarrativeTimeline(input: Record<string, unknown>): Promise<unknown>
    importNarrativeHistory(input: Record<string, unknown>): Promise<unknown>
    getEffectiveNarrativePreview(input: Record<string, unknown>): Promise<unknown>
    listLoomScriptMounts(input?: Record<string, unknown>): Promise<unknown>
    refreshLoomScriptMount(input: Record<string, unknown>): Promise<unknown>
    captureResourceAuthoring<T = unknown>(input: { resourceId: string }): Promise<T>
    diffResourceAuthoring<T = unknown>(input: Record<string, unknown>): Promise<T>
    applyResourceAuthoring<T = unknown>(input: Record<string, unknown>): Promise<T>
  }
  fakeDebug: {
    registerScenario(input: Record<string, unknown>): Promise<unknown>
    unregisterScenario(input: { scenarioId: string }): Promise<unknown>
    listScenarios(): Promise<unknown>
    bindExecution(input: Record<string, unknown>): Promise<unknown>
    getExecution(input: { debugRunId: string }): Promise<unknown>
    listExecutions(): Promise<unknown>
    pause(input: { debugRunId: string }): Promise<unknown>
    resume(input: { debugRunId: string }): Promise<unknown>
    step(input: { debugRunId: string }): Promise<unknown>
    abort(input: { debugRunId: string; reason?: string }): Promise<unknown>
    disposeExecution(input: { debugRunId: string }): Promise<unknown>
  }
  assets: {
    uploadImage(bytes: Uint8Array, contentType: string, label?: string): Promise<{ asset: { id: string } }>
  }
  cards: {
    get(cardId: string): Promise<{ card: { id: string; version?: number; name?: string; media?: { avatarAssetId?: string; coverAssetId?: string } } }>
    update(input: Record<string, unknown>): Promise<{ card: { id: string; version?: number; name?: string; media?: { avatarAssetId?: string; coverAssetId?: string } } }>
    importBundle(bytes: Uint8Array, options?: { replaceCardId?: string; replaceByArtifactId?: boolean }): Promise<unknown>
    importPng(bytes: Uint8Array, options?: { replaceCardId?: string; replaceByArtifactId?: boolean }): Promise<unknown>
  }
  extensions: {
    listPackages(): Promise<unknown>
    installPackage(input: { sourceDirectory: string }): Promise<unknown>
    installPackageZip(input: { base64: string }): Promise<unknown>
    reloadModule(input: {
      packageId: string
      moduleId: string
      target?: { kind: 'global' } | { kind: 'card'; cardId: string }
    }): Promise<unknown>
  }
}

export type ConnectStudioClientOptions = {
  token?: string
}

function resolveStudioToken(explicit?: string): string | undefined {
  const candidate = explicit ?? process.env.LOOM_DEV_TOKEN
  const trimmed = candidate?.trim()
  return trimmed ? trimmed : undefined
}

function formatBridgeAuthError(code: string | undefined, fallbackMessage: string): AuthoringCliError {
  if (code === 'auth.developer_bridge_disabled') {
    return new AuthoringCliError(
      'External CLI / Developer Bridge is disabled in LoomStudio. Enable it in LoomStudio Settings → General → 外部开发工具 / CLI 接入, copy the token, and pass --token <token> or set LOOM_DEV_TOKEN.',
      EXIT_CODE.RUNTIME_ERROR,
      code,
    )
  }
  if (code === 'auth.developer_bridge_token_required') {
    return new AuthoringCliError(
      'Developer Bridge token required. Copy the token from LoomStudio Settings → General → 外部开发工具 / CLI 接入 and pass --token <token> or set LOOM_DEV_TOKEN.',
      EXIT_CODE.RUNTIME_ERROR,
      code,
    )
  }
  if (code === 'auth.developer_bridge_token_invalid') {
    return new AuthoringCliError(
      'Invalid Developer Bridge token. Copy the current token from LoomStudio Settings → General → 外部开发工具 / CLI 接入.',
      EXIT_CODE.RUNTIME_ERROR,
      code,
    )
  }
  return new AuthoringCliError(fallbackMessage, EXIT_CODE.RUNTIME_ERROR, code || 'studio.auth_failed')
}

export async function connectStudioClient(
  rawEndpoint: string,
  options: ConnectStudioClientOptions = {},
): Promise<StudioRpcClient> {
  const endpoint = validateLoopbackEndpoint(rawEndpoint)
  const token = resolveStudioToken(options.token)
  const headers: Record<string, string> = {
    Origin: endpoint,
    'Content-Type': 'application/json',
    'x-loom-client': 'authoring-cli',
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`
  } else {
    const session = await fetch(`${endpoint}/auth/session`, {
      method: 'POST',
      headers,
      redirect: 'error',
    })
    if (!session.ok) {
      let errCode: string | undefined
      let errMessage: string | undefined
      try {
        const body = await session.json() as { error?: { code?: string; message?: string } }
        errCode = body?.error?.code
        errMessage = body?.error?.message
      } catch {
        // Ignore non-JSON error body
      }
      throw formatBridgeAuthError(errCode, errMessage ?? `Authentication failed: ${session.status}`)
    }
    const cookie = session.headers.get('set-cookie')?.split(';')[0]
    if (!cookie) {
      throw new AuthoringCliError('Authentication did not return a session cookie', EXIT_CODE.RUNTIME_ERROR, 'studio.auth_missing_cookie')
    }
    headers.Cookie = cookie
  }

  async function parseTrpcResponse<T>(response: Response, procedurePath: string): Promise<T> {
    let body: TrpcResponseEnvelope<T> & { error?: { code?: string; message?: string; data?: { code?: string; domainCode?: string; httpStatus?: number } } }
    try {
      body = await response.json() as TrpcResponseEnvelope<T> & { error?: { code?: string; message?: string; data?: { code?: string; domainCode?: string; httpStatus?: number } } }
    } catch {
      throw new AuthoringCliError(
        `Invalid RPC response from ${procedurePath} (HTTP ${response.status})`,
        EXIT_CODE.RUNTIME_ERROR,
        'studio.invalid_response',
      )
    }
    if (!response.ok || body.error) {
      const rawCode = body.error?.code
      if (rawCode && rawCode.startsWith('auth.developer_bridge_')) {
        throw formatBridgeAuthError(rawCode, body.error?.message ?? `Authentication failed (${response.status})`)
      }
      const message = body.error?.message ?? `RPC failed (${procedurePath}): ${response.status}`
      const domainCode = body.error?.data?.domainCode ?? ''
      const trpcCode = body.error?.data?.code ?? ''
      const conflict = response.status === 409
        || trpcCode === 'CONFLICT'
        || /conflict|stale/i.test(domainCode)
        || /conflict|snapshot changed/i.test(message)
      if (conflict) {
        throw new SyncConflictCliError(message, domainCode || 'studio.sync_conflict')
      }
      throw new AuthoringCliError(message, EXIT_CODE.RUNTIME_ERROR, domainCode || trpcCode || rawCode || 'studio.rpc_failed')
    }
    if (!body.result) {
      throw new AuthoringCliError(`Missing result in RPC response from ${procedurePath}`, EXIT_CODE.RUNTIME_ERROR, 'studio.invalid_response')
    }
    return body.result.data
  }

  async function query<T = unknown>(procedurePath: string, input?: unknown): Promise<T> {
    // Studio's tRPC HTTP adapter enforces POST with allowMethodOverride: true.
    const response = await fetch(`${endpoint}/trpc/${procedurePath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input ?? {}),
      redirect: 'error',
    })
    return parseTrpcResponse<T>(response, procedurePath)
  }

  async function mutation<T = unknown>(procedurePath: string, input?: unknown): Promise<T> {
    const response = await fetch(`${endpoint}/trpc/${procedurePath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input ?? {}),
      redirect: 'error',
    })
    return parseTrpcResponse<T>(response, procedurePath)
  }

  async function uploadBinary(
    path: string,
    bytes: Uint8Array,
    contentType: string,
    extraHeaders?: Record<string, string>,
  ): Promise<unknown> {
    const uploadHeaders: Record<string, string> = {
      Origin: endpoint,
      'x-loom-client': 'authoring-cli',
      'Content-Type': contentType,
      ...(headers.Authorization ? { Authorization: headers.Authorization } : {}),
      ...(headers.Cookie ? { Cookie: headers.Cookie } : {}),
      ...(extraHeaders ?? {}),
    }
    const response = await fetch(`${endpoint}${path}`, {
      method: 'POST',
      headers: uploadHeaders,
      body: Buffer.from(bytes),
      redirect: 'error',
    })
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new AuthoringCliError(
        `Invalid response from ${path} (HTTP ${response.status})`,
        EXIT_CODE.RUNTIME_ERROR,
        'studio.invalid_response',
      )
    }
    if (!response.ok) {
      const errObj = (body && typeof body === 'object' && 'error' in body)
        ? (body as { error?: { code?: string; message?: string } }).error
        : undefined
      if (errObj?.code?.startsWith('auth.developer_bridge_')) {
        throw formatBridgeAuthError(errObj.code, errObj.message ?? `Upload failed (${path}): HTTP ${response.status}`)
      }
      throw new AuthoringCliError(
        errObj?.message ?? `Upload failed (${path}): HTTP ${response.status}`,
        EXIT_CODE.RUNTIME_ERROR,
        errObj?.code ?? 'studio.upload_failed',
      )
    }
    return body
  }

  return {
    endpoint,
    query,
    mutation,
    logs: {
      list: input => query('logs.list', input ?? {}),
    },
    observations: {
      list: input => query('application.observations.list', input),
      get: input => query('application.observations.get', input),
      getBuild: input => query('application.observations.getBuild', input),
      getRequest: input => query('application.observations.getRequest', input),
    },
    application: {
      previewAgentTurn: input => query('application.previewAgentTurn', input),
      invokeAgentTurn: input => mutation('application.invokeAgentTurn', input),
      agentRunCreate: input => mutation('application.agent.run.create', input),
      agentRunState: input => query('application.agent.run.state', input),
      agentRunMutationApproval: input => mutation('application.agent.run.mutation-approval', input),
      agentRunCancel: input => mutation('application.agent.run.cancel', input),
      createAgentSession: input => mutation('application.createAgentSession', input),
      deleteAgentSession: input => mutation('application.deleteAgentSession', input),
      getStateSnapshot: input => query('application.getStateSnapshot', input),
      applyStateMutation: input => mutation('application.applyStateMutation', input),
      createNarrativeTimeline: input => mutation('application.createNarrativeTimeline', input),
      deleteNarrativeTimeline: input => mutation('application.deleteNarrativeTimeline', input),
      importNarrativeHistory: input => mutation('application.importNarrativeHistory', input),
      getEffectiveNarrativePreview: input => query('application.getEffectiveNarrativePreview', input),
      listLoomScriptMounts: input => query('application.listLoomScriptMounts', input ?? {}),
      refreshLoomScriptMount: input => mutation('application.refreshLoomScriptMount', input),
      captureResourceAuthoring: input => mutation('application.captureResourceAuthoring', input),
      diffResourceAuthoring: input => mutation('application.diffResourceAuthoring', input),
      applyResourceAuthoring: input => mutation('application.applyResourceAuthoring', input),
    },
    fakeDebug: {
      registerScenario: input => mutation('ai.fakeDebug.registerScenario', input),
      unregisterScenario: input => mutation('ai.fakeDebug.unregisterScenario', input),
      listScenarios: () => query('ai.fakeDebug.listScenarios'),
      bindExecution: input => mutation('ai.fakeDebug.bindExecution', input),
      getExecution: input => query('ai.fakeDebug.getExecution', input),
      listExecutions: () => query('ai.fakeDebug.listExecutions'),
      pause: input => mutation('ai.fakeDebug.pause', input),
      resume: input => mutation('ai.fakeDebug.resume', input),
      step: input => mutation('ai.fakeDebug.step', input),
      abort: input => mutation('ai.fakeDebug.abort', input),
      disposeExecution: input => mutation('ai.fakeDebug.disposeExecution', input),
    },
    assets: {
      uploadImage: (bytes, contentType, label) => uploadBinary('/assets', bytes, contentType, {
        'x-loom-asset-kind': 'image',
        ...(label ? { 'x-loom-asset-label': label } : {}),
      }) as Promise<{ asset: { id: string } }>,
    },
    cards: {
      get: cardId => query('application.getCard', { cardId }),
      update: input => mutation('application.updateCard', input),
      importBundle: (bytes, options) => uploadBinary('/cards/import/loomcard', bytes, 'application/octet-stream', buildCardImportHeaders(options)),
      importPng: (bytes, options) => uploadBinary('/cards/import/png', bytes, 'image/png', buildCardImportHeaders(options)),
    },
    extensions: {
      listPackages: () => query('extensions.listPackages'),
      installPackage: input => mutation('extensions.installPackage', input),
      installPackageZip: input => mutation('extensions.installPackageZip', input),
      reloadModule: input => mutation('extensions.reloadModule', input),
    },
  }
}

function buildCardImportHeaders(options?: { replaceCardId?: string; replaceByArtifactId?: boolean }): Record<string, string> | undefined {
  if (!options?.replaceCardId && !options?.replaceByArtifactId) return undefined
  return {
    ...(options.replaceCardId ? { 'x-loom-replace-card-id': options.replaceCardId } : {}),
    ...(options.replaceByArtifactId ? { 'x-loom-dedupe-artifact': '1' } : {}),
  }
}
