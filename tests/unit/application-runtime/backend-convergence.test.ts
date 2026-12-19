import { createApplicationRuntime } from '@loom-studio/application-runtime'
import {
  createAgentStore,
  createNarrativeStore,
  createNarrativeSwipeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createMemorySecretBackend, createSecretStore } from '@loom-studio/kernel/secret-store'
import { createId } from '@loom-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProxiedFetch } from '../../../packages/application-runtime/src/runtime/providers-runtime.js'

function createHarness(initialIso = '2026-12-20T10:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const now = () => new Date(currentMs).toISOString()
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const documents = createSqliteDocumentStore({ engine })
  const promptResources = createPromptResourceStore({ engine, now })
  const narratives = createNarrativeStore({ engine })
  const swipes = createNarrativeSwipeStore({ engine, now })
  const agents = createAgentStore({ engine })
  const secretBackend = createMemorySecretBackend()
  const secrets = createSecretStore({
    engine,
    backend: secretBackend,
    createId,
    now,
    authorizeUse: () => true,
  })
  const runtime = createApplicationRuntime({
    dataEngine: engine,
    documents,
    promptResources,
    narratives,
    agents,
    secrets,
    clock: { now: () => new Date(currentMs) },
  })
  return { engine, documents, promptResources, narratives, swipes, agents, secrets, runtime, now }
}

describe('Backend convergence regression tests', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('bypasses proxy for loopback URLs (string, URL, and Request) while routing external URLs via proxy', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }))
    const proxiedFetch = createProxiedFetch(() => 'http://127.0.0.1:7890')

    await proxiedFetch('http://127.0.0.1:18011')
    await proxiedFetch(new URL('http://127.0.0.1:18011'))
    await proxiedFetch(new Request('http://127.0.0.1:5999', { method: 'POST' }))

    expect(fetchSpy).toHaveBeenCalledTimes(3)

    // External URL should NOT call globalThis.fetch when a proxy is configured (routes through undici ProxyAgent)
    fetchSpy.mockClear()
    await expect(proxiedFetch('https://cdn.example/fog.zip')).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('physically purges root/secondary agent sessions, transcripts, and swipe groups on permanent delete', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()
      const preset = await h.runtime.createAgentPreset({ name: 'Default Preset' })

      const cardA = await h.runtime.createCard({ name: 'Iris', opening: 'Opening A' })
      const timelineA = await h.runtime.createNarrativeTimeline({ cardId: cardA.card.id, title: 'Story A' })
      const secondaryA = await h.runtime.createAgentSession({
        agentPresetId: preset.agentPreset.id,
        timelineId: timelineA.timeline.id,
        title: 'Story A Sidekick',
      })
      const rootSessionA = await h.agents.getSession(timelineA.timeline.id)
      expect(rootSessionA).not.toBeNull()
      await h.runtime.appendAgentTranscriptEntries({
        agentSessionId: timelineA.timeline.id,
        expectedEntryCount: rootSessionA!.entryCount,
        entries: [{ entry: { kind: 'message', role: 'assistant', content: 'Root line A' } }],
      })
      await h.runtime.appendAgentTranscriptEntries({
        agentSessionId: secondaryA.session.id,
        expectedEntryCount: secondaryA.session.entryCount,
        entries: [{ entry: { kind: 'message', role: 'user', content: 'Sidekick line A' } }],
      })
      await h.engine.transact({ actor: { kind: 'client', id: 'test' }, reason: 'test.swipe' }, async tx => {
        h.swipes.transaction(tx).save({
          id: createId('swipe'),
          timelineId: timelineA.timeline.id,
          branchId: timelineA.branch.id,
          input: 'Input A',
          baselineStateRevisionId: timelineA.branch.stateHeadRevisionId,
          agentSessionId: timelineA.timeline.id,
          baseEntryCount: 0,
          generation: 1,
          revision: 1,
          closed: false,
          createdAt: h.now(),
          updatedAt: h.now(),
          candidates: [{ id: createId('cand'), agentSessionId: timelineA.timeline.id, stateRevisionId: '', mode: 'initial', status: 'completed', runIds: [], createdAt: h.now() }],
        })
      })

      // 1. Permanent timeline delete must leave zero rows in agent_sessions, agent_transcript_entries, narrative_swipe_groups
      await h.runtime.deleteNarrativeTimeline({ timelineId: timelineA.timeline.id, permanent: true })
      const countsAfterTimelinePurge = await h.engine.read(db => ({
        sessions: (db.prepare('SELECT COUNT(*) AS n FROM agent_sessions WHERE id IN (?, ?)').get(timelineA.timeline.id, secondaryA.session.id) as { n: number }).n,
        transcripts: (db.prepare('SELECT COUNT(*) AS n FROM agent_transcript_entries WHERE agent_session_id IN (?, ?)').get(timelineA.timeline.id, secondaryA.session.id) as { n: number }).n,
        swipes: (db.prepare('SELECT COUNT(*) AS n FROM narrative_swipe_groups WHERE timeline_id = ?').get(timelineA.timeline.id) as { n: number }).n,
      }))
      expect(countsAfterTimelinePurge).toEqual({ sessions: 0, transcripts: 0, swipes: 0 })

      // 2. Permanent card delete with includePlayData: true must also leave zero rows
      const cardB = await h.runtime.createCard({ name: 'Nova', opening: 'Opening B' })
      const timelineB = await h.runtime.createNarrativeTimeline({ cardId: cardB.card.id, title: 'Story B' })
      const secondaryB = await h.runtime.createAgentSession({
        agentPresetId: preset.agentPreset.id,
        timelineId: timelineB.timeline.id,
        title: 'Story B Sidekick',
      })
      const rootSessionB = await h.agents.getSession(timelineB.timeline.id)
      await h.runtime.appendAgentTranscriptEntries({
        agentSessionId: timelineB.timeline.id,
        expectedEntryCount: rootSessionB!.entryCount,
        entries: [{ entry: { kind: 'message', role: 'assistant', content: 'Root line B' } }],
      })
      await h.engine.transact({ actor: { kind: 'client', id: 'test' }, reason: 'test.swipe' }, async tx => {
        h.swipes.transaction(tx).save({
          id: createId('swipe'),
          timelineId: timelineB.timeline.id,
          branchId: timelineB.branch.id,
          input: 'Input B',
          baselineStateRevisionId: timelineB.branch.stateHeadRevisionId,
          agentSessionId: timelineB.timeline.id,
          baseEntryCount: 0,
          generation: 1,
          revision: 1,
          closed: false,
          createdAt: h.now(),
          updatedAt: h.now(),
          candidates: [{ id: createId('cand'), agentSessionId: timelineB.timeline.id, stateRevisionId: '', mode: 'initial', status: 'completed', runIds: [], createdAt: h.now() }],
        })
      })

      await h.runtime.deleteCards({
        cardIds: [cardB.card.id],
        includePlayData: true,
        permanent: true,
      })
      const countsAfterCardPurge = await h.engine.read(db => ({
        sessions: (db.prepare('SELECT COUNT(*) AS n FROM agent_sessions WHERE id IN (?, ?)').get(timelineB.timeline.id, secondaryB.session.id) as { n: number }).n,
        transcripts: (db.prepare('SELECT COUNT(*) AS n FROM agent_transcript_entries WHERE agent_session_id IN (?, ?)').get(timelineB.timeline.id, secondaryB.session.id) as { n: number }).n,
        swipes: (db.prepare('SELECT COUNT(*) AS n FROM narrative_swipe_groups WHERE timeline_id = ?').get(timelineB.timeline.id) as { n: number }).n,
      }))
      expect(countsAfterCardPurge).toEqual({ sessions: 0, transcripts: 0, swipes: 0 })
    } finally {
      await h.engine.close()
    }
  })

  it('hides secondary sessions of a trashed timeline from list/runStates/search and restores them with the timeline', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()
      const preset = await h.runtime.createAgentPreset({ name: 'Search Preset' })
      const card = await h.runtime.createCard({ name: 'Echo', opening: 'Start' })
      const timeline = await h.runtime.createNarrativeTimeline({ cardId: card.card.id, title: 'Hidden Story' })
      const secondary = await h.runtime.createAgentSession({
        agentPresetId: preset.agentPreset.id,
        timelineId: timeline.timeline.id,
        title: 'UniqueSecondarySessionTitle',
      })
      const standalone = await h.runtime.createAgentSession({
        agentPresetId: preset.agentPreset.id,
        title: 'StandaloneVisibleSession',
      })

      // Before trash: both visible
      expect((await h.runtime.listAgentSessions()).sessions.map(s => s.id)).toEqual(
        expect.arrayContaining([secondary.session.id, standalone.session.id]),
      )
      expect((await h.runtime.searchResources({ query: 'UniqueSecondarySessionTitle' })).items.map(i => i.id)).toContain(`session:${secondary.session.id}`)

      // Move timeline to Trash
      await h.runtime.deleteNarrativeTimeline({ timelineId: timeline.timeline.id })

      // Secondary session is hidden everywhere, standalone session remains visible
      const sessionsAfterTrash = (await h.runtime.listAgentSessions()).sessions.map(s => s.id)
      expect(sessionsAfterTrash).not.toContain(secondary.session.id)
      expect(sessionsAfterTrash).toContain(standalone.session.id)

      const runStatesAfterTrash = (await h.agents.listRunStates()).map(s => s.agentSessionId)
      expect(runStatesAfterTrash).not.toContain(secondary.session.id)

      const searchAfterTrash = (await h.runtime.searchResources({ query: 'UniqueSecondarySessionTitle' })).items.map(i => i.id)
      expect(searchAfterTrash).not.toContain(`session:${secondary.session.id}`)

      // Restore timeline from Trash -> secondary session reappears automatically
      const trash = await h.runtime.listTrash({ entityKind: 'timeline' })
      expect(trash.items).toHaveLength(1)
      await h.runtime.restoreTrashItem({ id: trash.items[0]!.id })

      expect((await h.runtime.listAgentSessions()).sessions.map(s => s.id)).toContain(secondary.session.id)
      expect((await h.runtime.searchResources({ query: 'UniqueSecondarySessionTitle' })).items.map(i => i.id)).toContain(`session:${secondary.session.id}`)
    } finally {
      await h.engine.close()
    }
  })

  it('serializes concurrent provider credential rotations without leaving orphaned active secrets', async () => {
    const h = createHarness()
    try {
      await h.runtime.initialize()
      const created = await h.runtime.createProviderProfile({
        providerExtensionId: 'official.openai',
        displayName: 'OpenAI Main',
        config: { baseUrl: 'https://cdn.example/fog.zip' },
        credential: { apiKey: 'sk-initial-0000000000' },
      })

      await Promise.all([
        h.runtime.updateProviderProfile({
          providerProfileId: created.providerProfile.id,
          credential: { apiKey: 'sk-rotation-1111111111' },
        }),
        h.runtime.updateProviderProfile({
          providerProfileId: created.providerProfile.id,
          credential: { apiKey: 'sk-rotation-2222222222' },
        }),
        h.runtime.updateProviderProfile({
          providerProfileId: created.providerProfile.id,
          credential: { apiKey: 'sk-rotation-3333333333' },
        }),
      ])

      const activeSecrets = await h.engine.read(db =>
        db.prepare("SELECT COUNT(*) AS n FROM secret_metadata WHERE owner_id = ? AND state = 'active'").get(created.providerProfile.id) as { n: number },
      )
      expect(activeSecrets.n).toBe(1)
    } finally {
      await h.engine.close()
    }
  })
})
