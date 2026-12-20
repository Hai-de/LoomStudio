import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createApplicationSessionAuth } from '../../../apps/studio-server/src/http/application-session-auth.js'
import { createDeveloperBridgeSettingsStore } from '../../../apps/studio-server/src/http/developer-bridge-settings.js'

function mockReq(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as unknown as IncomingMessage
}

function mockRes() {
  let status = 0
  let resHeaders: Record<string, string> = {}
  const res = {
    writeHead(code: number, h?: Record<string, string>) {
      status = code
      if (h) resHeaders = h
      return res
    },
    end() { return res },
  } as unknown as ServerResponse
  return { res, getStatus: () => status, getHeaders: () => resHeaders }
}

describe('Developer Bridge settings & auth gate', () => {
  it('defaults to disabled, persists token with 0600 permissions, and gates CLI requests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-dev-bridge-'))
    try {
      const file = join(dir, 'developer-bridge.json')
      const store = createDeveloperBridgeSettingsStore({ filename: file })
      expect(store.get()).toEqual({ enabled: false, token: null })

      const auth = createApplicationSessionAuth({ developerBridge: store })

      // 1. Default OFF: external CLI is rejected with 403 developer_bridge_disabled
      const { res: res1 } = mockRes()
      const bootCliOff = auth.bootstrapRequest!(mockReq({ origin: 'http://localhost:18010', host: 'localhost:18010', 'x-loom-client': 'authoring-cli' }), res1)
      expect(bootCliOff).toMatchObject({ ok: false, failure: { status: 403, code: 'auth.developer_bridge_disabled' } })

      const authCliOff = auth.authenticateRequest!(mockReq({ 'x-loom-client': 'authoring-cli', authorization: 'Bearer anything' }))
      expect(authCliOff).toMatchObject({ ok: false, failure: { status: 403, code: 'auth.developer_bridge_disabled' } })

      // 2. Browser session bootstrap & cookie auth remain unaffected
      const { res: resBrowser, getStatus, getHeaders } = mockRes()
      const bootBrowser = auth.bootstrapRequest!(mockReq({ origin: 'http://localhost:18010', host: 'localhost:18010' }), resBrowser)
      expect(bootBrowser).toEqual({ ok: true })
      expect(getStatus()).toBe(204)
      const cookie = getHeaders()['set-cookie']!.split(';')[0]!
      const authBrowser = auth.authenticateRequest!(mockReq({ cookie }))
      expect(authBrowser.ok).toBe(true)
      if (authBrowser.ok) expect(authBrowser.session.clientId).toMatch(/^session:/)

      // 3. Enable bridge -> generates token and persists file with 0600 mode
      const enabled = store.update({ enabled: true })
      expect(enabled.enabled).toBe(true)
      expect(enabled.token).toMatch(/^loom_dev_[A-Za-z0-9_-]+$/)
      expect(statSync(file).mode & 0o777).toBe(0o600)

      // 4. Missing or invalid Bearer token -> 401
      const missing = auth.authenticateRequest!(mockReq({ 'x-loom-client': 'authoring-cli' }))
      expect(missing).toMatchObject({ ok: false, failure: { status: 401, code: 'auth.developer_bridge_token_required' } })

      const wrong = auth.authenticateRequest!(mockReq({ 'x-loom-client': 'authoring-cli', authorization: 'Bearer wrong' }))
      expect(wrong).toMatchObject({ ok: false, failure: { status: 401, code: 'auth.developer_bridge_token_invalid' } })

      // 5. Valid Bearer token -> authenticated as dev-bridge:cli
      const valid = auth.authenticateRequest!(mockReq({ 'x-loom-client': 'authoring-cli', authorization: `Bearer ${enabled.token}` }))
      expect(valid).toEqual({ ok: true, session: { clientId: 'dev-bridge:cli', sessionId: 'dev-bridge' } })

      // 6. Regenerating token invalidates old token and accepts new token
      const rotated = store.update({ regenerateToken: true })
      expect(rotated.token).not.toBe(enabled.token)
      expect(auth.authenticateRequest!(mockReq({ authorization: `Bearer ${enabled.token}` }))).toMatchObject({
        ok: false,
        failure: { status: 401, code: 'auth.developer_bridge_token_invalid' },
      })
      expect(auth.authenticateRequest!(mockReq({ authorization: `Bearer ${rotated.token}` }))).toEqual({
        ok: true,
        session: { clientId: 'dev-bridge:cli', sessionId: 'dev-bridge' },
      })

      // 7. Re-reading from disk preserves enabled state & token
      const reloaded = createDeveloperBridgeSettingsStore({ filename: file })
      expect(reloaded.get()).toEqual(rotated)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
