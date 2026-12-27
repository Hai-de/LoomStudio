import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type DeveloperBridgeSettings = {
  enabled: boolean
  token?: string
}

export type DeveloperBridgeSettingsView = {
  enabled: boolean
  token: string | null
}

export type DeveloperBridgeSettingsUpdateInput = {
  enabled?: boolean
  regenerateToken?: boolean
}

export type DeveloperBridgeVerifyResult = 'ok' | 'disabled' | 'invalid'

export type DeveloperBridgeSettingsStore = {
  get(): DeveloperBridgeSettingsView
  update(input: DeveloperBridgeSettingsUpdateInput): DeveloperBridgeSettingsView
  verifyToken(candidate: string): DeveloperBridgeVerifyResult
}

export function createDeveloperBridgeSettingsStore(options: {
  filename: string
}): DeveloperBridgeSettingsStore {
  let settings = readSettings(options.filename)

  return {
    get: () => toView(settings),
    update: input => {
      const nextEnabled = input.enabled ?? settings.enabled
      let nextToken = settings.token
      if (input.regenerateToken || (nextEnabled && !nextToken)) {
        nextToken = generateBridgeToken()
      }
      const next: DeveloperBridgeSettings = {
        enabled: nextEnabled,
        ...(nextToken ? { token: nextToken } : {}),
      }
      writeSettingsAtomicallySync(options.filename, next)
      settings = next
      return toView(settings)
    },
    verifyToken: candidate => {
      if (!settings.enabled) return 'disabled'
      if (!settings.token || !candidate) return 'invalid'
      return safeEqual(candidate, settings.token) ? 'ok' : 'invalid'
    },
  }
}

function generateBridgeToken(): string {
  return `loom_dev_${randomBytes(24).toString('base64url')}`
}

function readSettings(filename: string): DeveloperBridgeSettings {
  let text: string
  try {
    text = readFileSync(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { enabled: false }
    }
    throw error
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const enabled = parsed?.enabled === true
    const token = typeof parsed?.token === 'string' && parsed.token.trim().length > 0
      ? parsed.token.trim()
      : undefined
    return { enabled, ...(token ? { token } : {}) }
  } catch {
    return { enabled: false }
  }
}

function writeSettingsAtomicallySync(filename: string, settings: DeveloperBridgeSettings): void {
  mkdirSync(dirname(filename), { recursive: true })
  const temp = `${filename}.tmp`
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, filename)
}

function toView(settings: DeveloperBridgeSettings): DeveloperBridgeSettingsView {
  return {
    enabled: settings.enabled,
    token: settings.token ?? null,
  }
}

function safeEqual(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate)
  const expectedBytes = Buffer.from(expected)
  return candidateBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(candidateBytes, expectedBytes)
}
