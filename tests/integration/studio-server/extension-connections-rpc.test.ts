import { describe, expect, it } from 'vitest'
import { callRpc, withStudioServer } from './helpers.js'

describe('Extension connection RPC', () => {
  it('stores connection profiles with write-only credentials and deletes them', async () => {
    await withStudioServer(async port => {
      const input = {
        packageId: 'example.connection-extension',
        target: { kind: 'global' },
        connectionId: 'revnovel',
        displayName: 'Revnovel',
        config: { baseUrl: 'https://revnovel.example/core/v1', model: 'rewrite-v1' },
        credential: { apiKey: 'secret-value' },
      }
      const saved = await callRpc<{ profile: Record<string, unknown> }>(
        port,
        'application.saveExtensionConnectionProfile',
        input,
      )
      expect(saved.profile).toMatchObject({
        packageId: input.packageId,
        connectionId: input.connectionId,
        displayName: input.displayName,
        config: input.config,
        credentialConfigured: true,
        authKind: 'fields',
      })
      expect(JSON.stringify(saved)).not.toContain('secret-value')

      const listed = await callRpc<{ profiles: Array<Record<string, unknown>> }>(
        port,
        'application.listExtensionConnections',
        { packageId: input.packageId },
      )
      expect(listed.profiles).toHaveLength(1)
      expect(listed.profiles[0]).toMatchObject(saved.profile)
      expect(JSON.stringify(listed)).not.toContain('secret-value')

      const profileId = saved.profile.id
      expect(typeof profileId).toBe('string')
      await expect(callRpc(port, 'application.deleteExtensionConnectionProfile', { profileId }))
        .resolves.toEqual({ deletedId: profileId })
      const afterDelete = await callRpc<{ profiles: Array<Record<string, unknown>> }>(
        port,
        'application.listExtensionConnections',
        { packageId: input.packageId },
      )
      expect(afterDelete.profiles).toEqual([])
    })
  })
})
