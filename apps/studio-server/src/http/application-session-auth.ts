import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeveloperBridgeSettingsStore } from './developer-bridge-settings.js'

const cookieName = 'loom_studio_session'
const cliClientHeader = 'x-loom-client'

export type ApplicationSession = {
  clientId: string
  sessionId: string
}

export type AuthFailure = {
  status: 401 | 403
  code: string
  message: string
}

export type AuthResult =
  | { ok: true; session: ApplicationSession }
  | { ok: false; failure: AuthFailure }

export type ApplicationSessionAuth = {
  authenticate(request: IncomingMessage): ApplicationSession | undefined
  authenticateRequest?(request: IncomingMessage): AuthResult
  bootstrap(request: IncomingMessage, response: ServerResponse): boolean
  bootstrapRequest?(request: IncomingMessage, response: ServerResponse): { ok: true } | { ok: false; failure: AuthFailure }
  hasAllowedOrigin(request: IncomingMessage): boolean
}

export function createApplicationSessionAuth(options: {
  allowedOrigins?: string[]
  allowPrivateNetworkOrigins?: boolean
  developerBridge?: DeveloperBridgeSettingsStore
} = {}): ApplicationSessionAuth {
  const token = randomBytes(32).toString('base64url')
  const sessionId = randomUUID()
  const allowedOrigins = new Set((options.allowedOrigins ?? []).map(normalizeAllowedOrigin))
  const allowPrivateNetworkOrigins = options.allowPrivateNetworkOrigins ?? false
  const developerBridge = options.developerBridge
  const session = {
    clientId: `session:${sessionId}`,
    sessionId,
  }
  const devBridgeSession: ApplicationSession = {
    clientId: 'dev-bridge:cli',
    sessionId: 'dev-bridge',
  }

  function authenticateRequest(request: IncomingMessage): AuthResult {
    const bearer = readBearerToken(request)
    if (bearer !== undefined) {
      if (!developerBridge) {
        return {
          ok: false,
          failure: {
            status: 403,
            code: 'auth.developer_bridge_disabled',
            message: 'External CLI / Developer Bridge is disabled. Enable it in LoomStudio Settings → General → External CLI / Developer Bridge.',
          },
        }
      }
      const verified = developerBridge.verifyToken(bearer)
      if (verified === 'ok') {
        return { ok: true, session: devBridgeSession }
      }
      if (verified === 'disabled') {
        return {
          ok: false,
          failure: {
            status: 403,
            code: 'auth.developer_bridge_disabled',
            message: 'External CLI / Developer Bridge is disabled. Enable it in LoomStudio Settings → General → External CLI / Developer Bridge.',
          },
        }
      }
      return {
        ok: false,
        failure: {
          status: 401,
          code: 'auth.developer_bridge_token_invalid',
          message: 'Invalid Developer Bridge token. Copy the current token from LoomStudio Settings → General → External CLI / Developer Bridge.',
        },
      }
    }

    if (isExternalCliRequest(request)) {
      if (!developerBridge || !developerBridge.get().enabled) {
        return {
          ok: false,
          failure: {
            status: 403,
            code: 'auth.developer_bridge_disabled',
            message: 'External CLI / Developer Bridge is disabled. Enable it in LoomStudio Settings → General → External CLI / Developer Bridge.',
          },
        }
      }
      return {
        ok: false,
        failure: {
          status: 401,
          code: 'auth.developer_bridge_token_required',
          message: 'Developer Bridge token required. Pass --token <token> or set LOOM_DEV_TOKEN from LoomStudio Settings.',
        },
      }
    }

    const candidate = readCookie(request, cookieName)
    if (candidate && safeEqual(candidate, token)) {
      return { ok: true, session }
    }
    return {
      ok: false,
      failure: {
        status: 401,
        code: 'auth.unauthorized',
        message: 'Application session required',
      },
    }
  }

  function bootstrapRequest(request: IncomingMessage, response: ServerResponse): { ok: true } | { ok: false; failure: AuthFailure } {
    if (isExternalCliRequest(request)) {
      if (!developerBridge || !developerBridge.get().enabled) {
        return {
          ok: false,
          failure: {
            status: 403,
            code: 'auth.developer_bridge_disabled',
            message: 'External CLI / Developer Bridge is disabled. Enable it in LoomStudio Settings → General → External CLI / Developer Bridge.',
          },
        }
      }
      return {
        ok: false,
        failure: {
          status: 401,
          code: 'auth.developer_bridge_token_required',
          message: 'Developer Bridge token required. Pass --token <token> or set LOOM_DEV_TOKEN from LoomStudio Settings.',
        },
      }
    }
    if (!hasAllowedOrigin(request, allowedOrigins, allowPrivateNetworkOrigins)) {
      return {
        ok: false,
        failure: {
          status: 403,
          code: 'auth.origin_forbidden',
          message: 'Request origin is not allowed',
        },
      }
    }
    const secure = request.headers.origin?.startsWith('https://') ?? false
    response.writeHead(204, {
      'cache-control': 'no-store',
      'set-cookie': serializeSessionCookie(token, secure),
    })
    response.end()
    return { ok: true }
  }

  return {
    hasAllowedOrigin: request => hasAllowedOrigin(request, allowedOrigins, allowPrivateNetworkOrigins),
    authenticate: request => {
      const result = authenticateRequest(request)
      return result.ok ? result.session : undefined
    },
    authenticateRequest,
    bootstrap: (request, response) => bootstrapRequest(request, response).ok,
    bootstrapRequest,
  }
}

function hasAllowedOrigin(
  request: IncomingMessage,
  allowedOrigins: ReadonlySet<string>,
  allowPrivateNetworkOrigins: boolean = false,
): boolean {
  const origin = request.headers.origin
  const host = request.headers.host
  if (!origin || Array.isArray(origin) || !host) return false
  try {
    const parsed = new URL(origin)
    const hostnameAllowed = isLoopbackHostname(parsed.hostname)
      || (allowPrivateNetworkOrigins && isPrivateNetworkHostname(parsed.hostname))
    return parsed.origin === origin
      && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && hostnameAllowed
      && (parsed.host === host || allowedOrigins.has(parsed.origin))
  } catch {
    return false
  }
}

function normalizeAllowedOrigin(origin: string): string {
  const parsed = new URL(origin)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !isLoopbackHostname(parsed.hostname) || parsed.origin !== origin) {
    throw new Error(`Application session allowed origin must be an exact loopback origin: ${origin}`)
  }
  return parsed.origin
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
}

function isPrivateNetworkHostname(hostname: string): boolean {
  if (isLoopbackHostname(hostname)) return true
  if (hostname.endsWith('.local')) return true
  const parts = hostname.split('.').map(Number)
  if (parts.length === 4 && parts.every(p => Number.isInteger(p) && p >= 0 && p <= 255)) {
    const [a, b] = parts
    if (a === 10) return true
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    return false
  }
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const raw = hostname.slice(1, -1).toLowerCase()
    if (raw.startsWith('fe80:') || raw.startsWith('fc') || raw.startsWith('fd')) return true
  }
  return false
}

function readBearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization
  if (!header || Array.isArray(header)) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() || ''
}

function isExternalCliRequest(request: IncomingMessage): boolean {
  const value = request.headers[cliClientHeader]
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'authoring-cli'
}

function readCookie(request: IncomingMessage, name: string): string | undefined {
  const header = request.headers.cookie
  if (!header) return undefined
  for (const entry of header.split(';')) {
    const separator = entry.indexOf('=')
    if (separator < 0 || entry.slice(0, separator).trim() !== name) continue
    return entry.slice(separator + 1).trim() || undefined
  }
  return undefined
}

function safeEqual(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate)
  const expectedBytes = Buffer.from(expected)
  return candidateBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(candidateBytes, expectedBytes)
}

function serializeSessionCookie(token: string, secure: boolean): string {
  return `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`
}
