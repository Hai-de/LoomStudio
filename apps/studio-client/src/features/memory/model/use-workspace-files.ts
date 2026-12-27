import { useCallback, useEffect, useRef, useState } from 'react'
import { createId } from '@loom-studio/shared'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { Translator } from '../../../shared/i18n/index.js'

export type WorkspaceRevision = Awaited<ReturnType<StudioApi['workspace']['get']>>
export type WorkspaceEntry = WorkspaceRevision['entries'][number]
export type WorkspaceOperation = Parameters<StudioApi['workspace']['mutate']>[0]['operations'][number]
export type WorkspaceDraft = { text: string; baselineText: string; revisionId: string }

const draftsByApi = new WeakMap<StudioApi, Map<string, WorkspaceDraft>>()
const unloadGuards = new WeakMap<Map<string, WorkspaceDraft>, (event: BeforeUnloadEvent) => void>()

function syncUnloadGuard(drafts: Map<string, WorkspaceDraft>) {
  const existing = unloadGuards.get(drafts)
  if (!drafts.size && existing) {
    window.removeEventListener('beforeunload', existing)
    unloadGuards.delete(drafts)
  } else if (drafts.size && !existing) {
    const listener = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    unloadGuards.set(drafts, listener)
    window.addEventListener('beforeunload', listener)
  }
}

export const WORKSPACE_MAX_BYTES = 32 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])
const formatError = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function useWorkspaceFiles(input: {
  api: StudioApi
  timelineId: string
  branchId: string
  t: Translator
  onDirtyChange?(dirty: boolean): void
  onEntryCommitted?(entry: WorkspaceEntry | undefined): void
}) {
  const { api, timelineId, branchId, t, onDirtyChange, onEntryCommitted } = input
  const [revision, setRevision] = useState<WorkspaceRevision>()
  const [directoryId, setDirectoryId] = useState<string>()
  const [selectedId, setSelectedId] = useState<string>()
  const [draft, setDraft] = useState('')
  const [baseline, setBaseline] = useState({ text: '', revisionId: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)

  const drafts = draftsByApi.get(api) ?? new Map<string, WorkspaceDraft>()
  if (!draftsByApi.has(api)) draftsByApi.set(api, drafts)
  const draftKey = useCallback((entryId: string) => JSON.stringify([timelineId, branchId, entryId]), [timelineId, branchId])

  const generation = useRef(0)
  const revisionEpoch = useRef(0)
  const refreshInFlight = useRef(false)
  const onEntryCommittedRef = useRef(onEntryCommitted)
  onEntryCommittedRef.current = onEntryCommitted

  const selected = revision?.entries.find(entry => entry.id === selectedId)
  const text = selected?.kind === 'file' && 'text' in selected.content
    ? selected.content.text
    : selectedId && drafts.has(draftKey(selectedId))
      ? baseline.text
      : undefined
  const dirty = text !== undefined && baseline.text !== draft

  const revisionRef = useRef(revision)
  const selectedIdRef = useRef(selectedId)
  const directoryIdRef = useRef(directoryId)
  const busyRef = useRef(busy)
  const dirtyRef = useRef(dirty)
  revisionRef.current = revision
  selectedIdRef.current = selectedId
  directoryIdRef.current = directoryId
  busyRef.current = busy
  dirtyRef.current = dirty

  const restoreDraft = useCallback((entry: WorkspaceEntry | undefined, value: WorkspaceRevision) => {
    const saved = entry?.kind === 'file' && 'text' in entry.content ? entry.content.text : ''
    const cached = entry ? drafts.get(draftKey(entry.id)) : undefined
    setDraft(cached?.text ?? saved)
    setBaseline({ text: cached?.baselineText ?? saved, revisionId: cached?.revisionId ?? value.id })
  }, [drafts, draftKey])

  const editDraft = useCallback((value: string) => {
    setDraft(value)
    if (!selectedId) return
    if (value === baseline.text) drafts.delete(draftKey(selectedId))
    else drafts.set(draftKey(selectedId), { text: value, baselineText: baseline.text, revisionId: baseline.revisionId })
    syncUnloadGuard(drafts)
  }, [selectedId, baseline.text, baseline.revisionId, drafts, draftKey])

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  useEffect(() => {
    const token = ++generation.current
    revisionEpoch.current++
    setRevision(undefined)
    setSelectedId(undefined)
    setDirectoryId(undefined)
    setDraft('')
    setError('')
    setBusy(true)
    api.workspace.get({ timelineId, branchId }).then(value => {
      if (token !== generation.current) return
      setRevision(value)
      const initial = value.entries.find(entry => !entry.parentId && entry.name === 'MEMORY.md' && entry.kind === 'file')
      setSelectedId(initial?.id)
      restoreDraft(initial, value)
    }).catch(reason => {
      if (token === generation.current) setError(formatError(reason))
    }).finally(() => {
      if (token === generation.current) setBusy(false)
    })
    return () => { generation.current++ }
  }, [api, timelineId, branchId, restoreDraft])

  useEffect(() => {
    setPreview('')
    setPreviewLoading(false)
    if (selected?.kind !== 'file' || !('blobId' in selected.content) || !IMAGE_TYPES.has(selected.content.mediaType ?? '')) return
    let disposed = false
    let url: string | undefined
    const mediaType = selected.content.mediaType
    setPreviewLoading(true)
    api.workspace.read({ timelineId, branchId, entryId: selected.id }).then(result => {
      if (disposed) return
      if (result.revisionId !== revision?.id) throw new Error(t('workspace.revisionChanged'))
      url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: mediaType }))
      setPreview(url)
    }).catch(reason => {
      if (!disposed) setError(formatError(reason))
    }).finally(() => {
      if (!disposed) setPreviewLoading(false)
    })
    return () => {
      disposed = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [api, timelineId, branchId, selected, revision?.id, t])

  const refresh = useCallback(async (background = false) => {
    if (busyRef.current || refreshInFlight.current) return
    if (dirtyRef.current) return
    const token = generation.current
    const epoch = revisionEpoch.current
    refreshInFlight.current = true
    if (!background) {
      setBusy(true)
      setError('')
    }
    try {
      const value = await api.workspace.get({ timelineId, branchId })
      if (token !== generation.current) return
      if (background && (dirtyRef.current || busyRef.current || epoch !== revisionEpoch.current)) return
      if (background && value.id === revisionRef.current?.id) {
        setError(current => (current ? '' : current))
        return
      }
      if (!background) setError(current => (current ? '' : current))
      revisionRef.current = value
      setRevision(value)
      const currentSelectedId = selectedIdRef.current
      const next = value.entries.find(entry => entry.id === currentSelectedId)
      if (currentSelectedId) drafts.delete(draftKey(currentSelectedId))
      syncUnloadGuard(drafts)
      setSelectedId(next?.id)
      restoreDraft(next, value)
      if (!value.entries.some(entry => entry.id === directoryIdRef.current)) setDirectoryId(undefined)
    } catch (reason) {
      if (token === generation.current) setError(formatError(reason))
    } finally {
      refreshInFlight.current = false
      if (token === generation.current && !background) setBusy(false)
    }
  }, [api, timelineId, branchId, drafts, draftKey, restoreDraft])

  useEffect(() => {
    const update = () => {
      if (document.visibilityState === 'visible' && !dirtyRef.current && !busyRef.current) void refresh(true)
    }
    window.addEventListener('focus', update)
    const timer = window.setInterval(update, 5000)
    return () => {
      window.removeEventListener('focus', update)
      window.clearInterval(timer)
    }
  }, [refresh])

  const selectEntry = useCallback((entry?: WorkspaceEntry) => {
    if (busy) return
    setSelectedId(entry?.id)
    setDirectoryId(entry?.kind === 'directory' ? entry.id : entry?.parentId)
    if (revision) restoreDraft(entry, revision)
    setError('')
  }, [busy, revision, restoreDraft])

  const mutate = useCallback(async (
    operations: WorkspaceOperation[],
    nextId = selectedId,
    expectedRevisionId = revision?.id,
  ) => {
    if (!revision || !expectedRevisionId || busy) return
    revisionEpoch.current++
    const token = generation.current
    setBusy(true)
    setError('')
    try {
      const result = await api.workspace.mutate({ timelineId, branchId, expectedRevisionId, operations })
      for (const entry of revision.entries) {
        const key = draftKey(entry.id)
        const cached = drafts.get(key)
        const committed = result.revision.entries.find(item => item.id === entry.id)
        const write = operations.find(operation => operation.kind === 'write' && operation.entryId === entry.id)
        if (!committed || (write?.kind === 'write' && cached?.text === write.content)) drafts.delete(key)
        else if (
          cached?.revisionId === revision.id
          && committed.kind === 'file'
          && 'text' in committed.content
          && committed.content.text === cached.baselineText
        ) {
          drafts.set(key, { ...cached, revisionId: result.revision.id })
        }
      }
      syncUnloadGuard(drafts)
      if (token !== generation.current) return true
      setRevision(result.revision)
      const next = result.revision.entries.find(entry => entry.id === nextId)
      setSelectedId(next?.id)
      restoreDraft(next, result.revision)
      setDirectoryId(next?.kind === 'directory' ? next.id : next?.parentId)
      onEntryCommittedRef.current?.(next)
      return true
    } catch (reason) {
      if (token === generation.current) setError(`${formatError(reason)}${t('workspace.editErrorSuffix')}`)
    } finally {
      if (token === generation.current) setBusy(false)
    }
  }, [api, timelineId, branchId, revision, selectedId, busy, drafts, draftKey, restoreDraft, t])

  const uploadFile = useCallback(async (file: File, parentId?: string) => {
    if (file.size > WORKSPACE_MAX_BYTES) {
      setError(t('workspace.fileTooLarge'))
      return
    }
    const token = generation.current
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (token !== generation.current) return
      const id = createId()
      const isText = file.type.startsWith('text/') || /\.(md|txt|json|ya?ml|toml|csv|tsv|log|js|ts|css|html|xml|svg)$/i.test(file.name)
      let content: string | number[] = Array.from(bytes)
      if (isText) {
        try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* Preserve non-UTF-8 bytes. */ }
      }
      await mutate([
        { kind: 'create', entry: { id, parentId, name: file.name, kind: 'file', content: { text: '' } } },
        { kind: 'write', entryId: id, content, mediaType: file.type || undefined },
      ], id)
    } catch (reason) {
      if (token === generation.current) setError(formatError(reason))
    }
  }, [mutate, t])

  const downloadSelected = useCallback(async () => {
    if (selected?.kind !== 'file') return
    setBusy(true)
    setError('')
    const token = generation.current
    try {
      const result = await api.workspace.read({ timelineId, branchId, entryId: selected.id })
      if (token !== generation.current) return
      if (result.revisionId !== revision?.id) throw new Error(t('workspace.revisionChanged'))
      const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: 'application/octet-stream' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = selected.name
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (reason) {
      if (token === generation.current) setError(formatError(reason))
    } finally {
      if (token === generation.current) setBusy(false)
    }
  }, [api, timelineId, branchId, selected, revision?.id, t])

  const saveDraft = useCallback(() => {
    if (!selected || !dirty) return
    if (new TextEncoder().encode(draft).byteLength > WORKSPACE_MAX_BYTES) {
      setError(t('workspace.fileTooLarge'))
      return
    }
    void mutate([{ kind: 'write', entryId: selected.id, content: draft }], selected.id, baseline.revisionId)
  }, [selected, dirty, draft, baseline.revisionId, mutate, t])

  const discardOrphanDraft = useCallback((key: string) => {
    drafts.delete(key)
    syncUnloadGuard(drafts)
    setRevision(value => (value ? { ...value } : value))
  }, [drafts])

  return {
    revision,
    directoryId,
    selectedId,
    selected,
    draft,
    baseline,
    text,
    dirty,
    busy,
    error,
    setError,
    preview,
    previewLoading,
    drafts,
    draftKey,
    selectEntry,
    editDraft,
    mutate,
    refresh,
    uploadFile,
    downloadSelected,
    saveDraft,
    discardOrphanDraft,
  }
}
