import { describe, expect, it } from 'vitest'
import { createApplicationSession, withStudioServer } from './helpers.js'

describe('Studio Server Developer Bridge auth gate', () => {
  it('blocks external CLI by default and unlocks with Settings toggle + Bearer token', async () => {
    await withStudioServer(async port => {
      const origin = ['http:', '', `127.0.0.1:${port}`].join('/')

      // 1. Default OFF: external CLI bootstrap & RPC are rejected with 403 developer_bridge_disabled
      const cliBootstrap = await fetch(`${origin}/auth/session`, {
        method: 'POST',
        headers: { origin, 'x-loom-client': 'authoring-cli' },
      })
      expect(cliBootstrap.status).toBe(403)
      await expect(cliBootstrap.json()).resolves.toMatchObject({
        error: { code: 'auth.developer_bridge_disabled' },
      })

      const cliDirect = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: 'Bearer fake-token',
        },
        body: JSON.stringify({ echo: 'nope' }),
      })
      expect(cliDirect.status).toBe(403)
      await expect(cliDirect.json()).resolves.toMatchObject({
        error: { code: 'auth.developer_bridge_disabled' },
      })

      // 2. Browser UI enables Developer Bridge via settings RPC
      const cookie = await createApplicationSession(port)
      const initial = await fetch(`${origin}/trpc/settings.developerBridge.get`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({}),
      })
      expect(initial.status).toBe(200)
      await expect(initial.json()).resolves.toMatchObject({
        result: { data: { enabled: false, token: null } },
      })

      const enabledRes = await fetch(`${origin}/trpc/settings.developerBridge.update`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ enabled: true }),
      })
      expect(enabledRes.status).toBe(200)
      const enabledBody = await enabledRes.json() as { result: { data: { enabled: boolean; token: string } } }
      expect(enabledBody.result.data.enabled).toBe(true)
      const token1 = enabledBody.result.data.token
      expect(token1).toMatch(/^loom_dev_[A-Za-z0-9_-]+$/)

      // 3. Enabled but missing/wrong token -> 401
      const missingToken = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-loom-client': 'authoring-cli' },
        body: JSON.stringify({ echo: 'missing' }),
      })
      expect(missingToken.status).toBe(401)
      await expect(missingToken.json()).resolves.toMatchObject({
        error: { code: 'auth.developer_bridge_token_required' },
      })

      const wrongToken = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: 'Bearer wrong-token',
        },
        body: JSON.stringify({ echo: 'wrong' }),
      })
      expect(wrongToken.status).toBe(401)
      await expect(wrongToken.json()).resolves.toMatchObject({
        error: { code: 'auth.developer_bridge_token_invalid' },
      })

      // 4. Valid Bearer token succeeds on RPC, but cannot mutate developerBridge settings
      const okPing = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: `Bearer ${token1}`,
        },
        body: JSON.stringify({ echo: 'bridge-ok' }),
      })
      expect(okPing.status).toBe(200)
      await expect(okPing.json()).resolves.toMatchObject({
        result: { data: { echo: 'bridge-ok' } },
      })

      const cliMutateSettings = await fetch(`${origin}/trpc/settings.developerBridge.update`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: `Bearer ${token1}`,
        },
        body: JSON.stringify({ regenerateToken: true }),
      })
      expect(cliMutateSettings.ok).toBe(false)

      // 5. Rotating token invalidates old token and accepts new token
      const rotatedRes = await fetch(`${origin}/trpc/settings.developerBridge.update`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ regenerateToken: true }),
      })
      expect(rotatedRes.status).toBe(200)
      const rotatedBody = await rotatedRes.json() as { result: { data: { enabled: boolean; token: string } } }
      const token2 = rotatedBody.result.data.token
      expect(token2).not.toBe(token1)

      const oldTokenRes = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: `Bearer ${token1}`,
        },
        body: JSON.stringify({ echo: 'old' }),
      })
      expect(oldTokenRes.status).toBe(401)

      const newTokenRes = await fetch(`${origin}/trpc/system.ping`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loom-client': 'authoring-cli',
          authorization: `Bearer ${token2}`,
        },
        body: JSON.stringify({ echo: 'new-ok' }),
      })
      expect(newTokenRes.status).toBe(200)
    })
  })
})
