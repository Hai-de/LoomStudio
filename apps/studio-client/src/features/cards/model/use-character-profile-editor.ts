import { t } from '../../../shared/i18n/index.js'
import { createId } from '@loom-studio/shared'
import { useState } from 'react'
import type { CharacterCardSummary } from './character-card-summary.js'
import { notify } from '../../../shared/notifications/index.js'

type CardProfilePatch = { cardId: string; expectedVersion?: number; name: string; userName: string; description: string; opening?: CharacterCardSummary['opening'] }

export function useCharacterProfileEditor({ selected, onUpdateCardProfile, refreshDetail, onRefreshCards }: {
  selected: CharacterCardSummary | undefined
  onUpdateCardProfile(patch: CardProfilePatch): Promise<unknown>
  refreshDetail(): Promise<unknown>
  onRefreshCards?(): Promise<unknown>
}) {
  const [nameDraft, setNameDraft] = useState(() => selected?.name ?? '')
  const [authorDraft, setAuthorDraft] = useState(() => selected?.userName ?? '')
  const [descDraft, setDescDraft] = useState(() => selected?.description ?? '')
  const [activeOpeningIndex, setActiveOpeningIndex] = useState(0)
  const [prevCardKey, setPrevCardKey] = useState(() => selected ? `${selected.id}:${selected.version ?? ''}` : '')
  const [prevCardId, setPrevCardId] = useState(() => selected?.id)

  const currentCardKey = selected ? `${selected.id}:${selected.version ?? ''}` : ''
  if (currentCardKey !== prevCardKey) {
    setPrevCardKey(currentCardKey)
    if (selected) {
      setNameDraft(selected.name ?? '')
      setAuthorDraft(selected.userName ?? '')
      setDescDraft(selected.description ?? '')
    }
  }

  let effectiveOpeningIndex = activeOpeningIndex
  if (selected?.id !== prevCardId) {
    setPrevCardId(selected?.id)
    setActiveOpeningIndex(0)
    effectiveOpeningIndex = 0
  }

  const totalOpenings = 1 + (selected?.opening?.alternatives?.length ?? 0)
  const activeOpening = effectiveOpeningIndex === 0 ? selected?.opening : selected?.opening?.alternatives?.[effectiveOpeningIndex - 1]

  const [openingDraft, setOpeningDraft] = useState(() => activeOpening?.content ?? '')
  const [openingTitleDraft, setOpeningTitleDraft] = useState(() => activeOpening?.title ?? '')
  const [prevOpeningRef, setPrevOpeningRef] = useState<{ cardId: string | undefined; opening: typeof activeOpening }>(() => ({
    cardId: selected?.id,
    opening: activeOpening,
  }))

  if (prevOpeningRef.cardId !== selected?.id || prevOpeningRef.opening !== activeOpening) {
    setPrevOpeningRef({ cardId: selected?.id, opening: activeOpening })
    setOpeningDraft(activeOpening?.content ?? '')
    setOpeningTitleDraft(activeOpening?.title ?? '')
  }

  async function saveCardField(patch: Partial<{ name: string; userName: string; description: string; opening: CharacterCardSummary['opening'] }>) {
    if (!selected) return
    try {
      await onUpdateCardProfile({
        cardId: selected.id,
        name: patch.name ?? selected.name,
        userName: patch.userName ?? (selected.userName ?? ''),
        description: patch.description ?? (selected.description ?? ''),
        opening: patch.opening !== undefined ? patch.opening : selected.opening,
      })
      await refreshDetail()
      await onRefreshCards?.()
      return true
    } catch (err) {
      notify.failure(t('misc.save.characterProfileFailed'), err)
    }
  }

  async function handleOpeningBlur(field: 'content' | 'title' = 'content') {
    if (!selected?.opening || !activeOpening) return
    const value = field === 'content' ? openingDraft : openingTitleDraft
    if (value === (activeOpening[field] ?? '')) return
    const updated = { ...activeOpening, [field]: value }
    const updatedOpening = activeOpeningIndex === 0 ? updated : {
      ...selected.opening,
      alternatives: selected.opening.alternatives?.map(candidate => candidate.id === activeOpening.id ? updated : candidate),
    }
    await saveCardField({ opening: updatedOpening })
  }

  async function handleAddAlternative() {
    if (!selected?.opening) return
    const currentAlts = selected.opening.alternatives ?? []
    const newAlts = [...currentAlts, { id: createId(), content: '' }]
    const updatedOpening = {
      ...selected.opening,
      alternatives: newAlts,
    }
    if (await saveCardField({ opening: updatedOpening })) setActiveOpeningIndex(newAlts.length)
  }

  async function handleDeleteAlternative() {
    if (!selected?.opening || activeOpeningIndex === 0) return
    const altIdx = activeOpeningIndex - 1
    const currentAlts = selected.opening?.alternatives ?? []
    const newAlts = currentAlts.filter((_, idx) => idx !== altIdx)
    const updatedOpening = {
      ...selected.opening,
      alternatives: newAlts,
    }
    if (await saveCardField({ opening: updatedOpening })) setActiveOpeningIndex(prev => Math.max(0, prev - 1))
  }

  return { nameDraft, setNameDraft, authorDraft, setAuthorDraft, descDraft, setDescDraft, activeOpeningIndex, setActiveOpeningIndex, activeOpening, openingTitleDraft, setOpeningTitleDraft, openingDraft, setOpeningDraft, totalOpenings, saveCardField, handleOpeningBlur, handleAddAlternative, handleDeleteAlternative }
}
