import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, Checkbox, Dialog, Textarea, TextInput } from '@loom-studio/ui'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import type { MacroOption, MacroSelectionMap, PlayerProfileState } from '@loom-studio/shared'
import type { ManagedExtensionPackage } from '../../../entities/extension.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { toggleExtensionPackage } from '../model/toggle-extension-package.js'
import { ExtensionEnableDialog } from './extension-enable-dialog.js'
import styles from './new-story-extensions.module.scss'

export type NewStorySetup = {
  extensionAdoptions: Array<{ packageId: string; target: 'global' | 'card' }>
  playerProfile: PlayerProfileState
  macroSelections?: MacroSelectionMap
}
type Candidate = NewStorySetup['extensionAdoptions'][number] & {
  id: string
  name: string
  selected: boolean
  issue?: string
  actionKind?: 'install' | 'enable'
  archiveVersion?: string
  extensionPackage?: ManagedExtensionPackage
}
type CardMacroChoice = {
  name: string
  defaultLabel?: string
  hasDefault: boolean
  options: MacroOption[]
  selectedOptionId: string
}
type Profile = Awaited<ReturnType<StudioApi['userProfiles']['get']>>['config']['profiles'][number]
type Prompt = {
  source: StudioApi
  cardId: string
  cardVersion?: number
  name: string
  candidates: Candidate[]
  cardMacros: CardMacroChoice[]
  profiles: Profile[]
  profileId: string
  playerProfile: PlayerProfileState
  loading: boolean
  busyId?: string
  actionError?: string
  error?: string
}

function copyProfile(profile?: Profile): PlayerProfileState {
  if (!profile) return { name: 'User', description: '' }
  return { name: profile.name, description: profile.description,
    ...(profile.avatarAssetId ? { avatarAssetId: profile.avatarAssetId } : {}) }
}

function buildCandidates(
  card: { id: string; extensionPackages?: Array<{ packageId: string; version: string }> },
  globalItems: readonly ManagedExtensionPackage[],
  localItems: readonly ManagedExtensionPackage[],
  installations: ReadonlyArray<{ id: string; participation?: string; packageVersion: string }>,
  t: Translator,
  previousSelection?: ReadonlyMap<string, boolean>,
): Candidate[] {
  const installedCandidates: Candidate[] = [...globalItems, ...localItems]
    .filter(pkg => pkg.participation === 'timeline')
    .map(pkg => {
      const target = pkg.target ?? { kind: 'global' as const }
      const id = extensionInstallationId(pkg.packageId, target)
      const installation = installations.find(item => item.id === id)
      const enabled = pkg.modules.some(module => module.desired.enabled)
      const issue = !pkg.available ? t('newStory.extensionUnavailable')
        : !enabled ? t('newStory.extensionDisabled')
          : !installation || installation.participation !== 'timeline' || installation.packageVersion !== pkg.version
            ? t('newStory.extensionUpdateRequired') : undefined
      const canSelect = enabled && !issue
      const prev = previousSelection?.get(id)
      return {
        id,
        packageId: pkg.packageId,
        target: target.kind,
        name: pkg.displayName,
        selected: canSelect ? (prev ?? true) : false,
        issue,
        ...(pkg.available && !enabled && pkg.modules.length > 0 ? { actionKind: 'enable' as const, extensionPackage: pkg } : {}),
      }
    })

  const installedCardIds = new Set(localItems.map(pkg => pkg.packageId))
  const uninstalledCardCandidates: Candidate[] = (card.extensionPackages ?? [])
    .filter(archive => !installedCardIds.has(archive.packageId))
    .map(archive => ({
      id: extensionInstallationId(archive.packageId, { kind: 'card', cardId: card.id }),
      packageId: archive.packageId,
      target: 'card' as const,
      name: archive.packageId,
      selected: false,
      issue: `角色卡携带 v${archive.version} · 尚未安装`,
      actionKind: 'install' as const,
      archiveVersion: archive.version,
    }))

  return [...uninstalledCardCandidates, ...installedCandidates]
}

/** Each creation owns a draft; selecting a template never updates the global profile. */
export function useNewStoryExtensions(api: StudioApi, t: Translator) {
  const [prompt, setPrompt] = useState<Prompt>()
  const [pendingEnable, setPendingEnable] = useState<ManagedExtensionPackage | null>(null)
  const profileId = useId()
  const nameId = useId()
  const descriptionId = useId()
  const profileHintId = useId()
  const pending = useRef<{ resolve(value: NewStorySetup | undefined): void } | undefined>(undefined)
  const finish = useCallback((value: NewStorySetup | undefined) => {
    const request = pending.current
    pending.current = undefined
    setPendingEnable(null)
    setPrompt(undefined)
    request?.resolve(value)
  }, [])
  useEffect(() => () => {
    pending.current?.resolve(undefined)
    pending.current = undefined
  }, [api])

  const refreshCandidates = useCallback(async (cardId: string, autoSelectPackageId?: string) => {
    const [{ card }, global, local, { installations }] = await Promise.all([
      api.cards.get(cardId),
      api.extensions.list(),
      api.extensions.list({ kind: 'card', cardId }),
      api.extensionInstallations.list(),
    ])
    setPrompt(current => {
      if (!current || current.cardId !== cardId) return current
      const prevMap = new Map(current.candidates.map(item => [item.id, item.selected]))
      const candidates = buildCandidates(card, global.items, local.items, installations, t, prevMap).map(item =>
        autoSelectPackageId && item.packageId === autoSelectPackageId && !item.issue
          ? { ...item, selected: true }
          : item,
      )
      return { ...current, cardVersion: card.version, candidates }
    })
    return { card, global, local }
  }, [api, t])

  const handleInstallCardExtension = useCallback(async (item: Candidate) => {
    if (!prompt || prompt.busyId || prompt.cardVersion === undefined) return
    setPrompt(current => current ? { ...current, busyId: item.id, actionError: undefined } : current)
    try {
      await api.extensions.installCard({
        cardId: prompt.cardId,
        expectedCardVersion: prompt.cardVersion,
        packageId: item.packageId,
      })
      const refreshed = await refreshCandidates(prompt.cardId, item.packageId)
      const installedPkg = refreshed.local.items.find(pkg => pkg.packageId === item.packageId)
      if (installedPkg && installedPkg.available && installedPkg.modules.length > 0 && !installedPkg.modules.every(module => module.desired.enabled)) {
        setPendingEnable(installedPkg)
      }
    } catch (error) {
      setPrompt(current => current ? { ...current, actionError: error instanceof Error ? error.message : String(error) } : current)
    } finally {
      setPrompt(current => current ? { ...current, busyId: undefined } : current)
    }
  }, [api, prompt, refreshCandidates])

  const handleConfirmEnable = useCallback(async (extensionPackage: ManagedExtensionPackage) => {
    if (!prompt) return
    const target = extensionPackage.target ?? { kind: 'global' as const }
    const id = extensionInstallationId(extensionPackage.packageId, target)
    setPendingEnable(null)
    setPrompt(current => current ? { ...current, busyId: id, actionError: undefined } : current)
    try {
      const { batchId } = await toggleExtensionPackage({
        packageId: extensionPackage.packageId,
        target,
        modules: extensionPackage.modules,
        enabled: true,
        start: api.extensions.startModuleBatch,
      })
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 300))
        try {
          const batch = await api.extensions.getModuleBatch(batchId)
          if (batch.state === 'completed') break
        } catch {
          break
        }
      }
      await refreshCandidates(prompt.cardId, extensionPackage.packageId)
    } catch (error) {
      setPrompt(current => current ? { ...current, actionError: error instanceof Error ? error.message : String(error) } : current)
    } finally {
      setPrompt(current => current ? { ...current, busyId: undefined } : current)
    }
  }, [api, prompt, refreshCandidates])

  const choose = useCallback((cardId: string): Promise<NewStorySetup | undefined> => {
    pending.current?.resolve(undefined)
    const initial: Prompt = { source: api, cardId, name: '', candidates: [], cardMacros: [], profiles: [], profileId: '', playerProfile: copyProfile(), loading: true }
    setPrompt(initial)
    return new Promise(resolve => {
      const request = { resolve }
      pending.current = request
      void Promise.all([
        api.cards.get(cardId), api.extensions.list(), api.extensions.list({ kind: 'card', cardId }),
        api.extensionInstallations.list(), api.userProfiles.get(),
      ]).then(([{ card }, global, local, { installations }, { config }]) => {
        if (pending.current !== request) return
        const candidates = buildCandidates(card, global.items, local.items, installations, t)
        const selected = config.profiles.find(profile => profile.id === config.currentProfileId)
        if (config.currentProfileId !== null && !selected) throw new Error(t('userProfile.loadFailed'))
        const cardMacros: CardMacroChoice[] = Object.entries(card.macroOptions ?? {})
          .filter(([, options]) => Array.isArray(options) && options.length > 0)
          .map(([macroName, options]) => {
            const hasDefault = Object.hasOwn(card.macros ?? {}, macroName)
            const defaultLabel = card.macroDefaultLabels?.[macroName]
            return {
              name: macroName,
              defaultLabel,
              hasDefault,
              options,
              selectedOptionId: hasDefault ? '' : (options[0]?.id ?? ''),
            }
          })
        setPrompt({ source: api, cardId, cardVersion: card.version, name: card.name, candidates, cardMacros, profiles: config.profiles,
          profileId: selected?.id ?? '', playerProfile: copyProfile(selected), loading: false })
      }).catch(error => {
        if (pending.current === request) setPrompt({ ...initial, loading: false,
          error: error instanceof Error ? error.message : String(error) })
      })
    })
  }, [api, t])

  const dialog = prompt?.source === api ? <>
    <Dialog open title={t('newStory.title')} onClose={() => finish(undefined)}
      closeLabel={t('newStory.close')} className={styles.dialog}
      description={t('newStory.intro', { name: prompt.name || t('newStory.currentCard') })}
      actions={<>
        <Button variant="ghost" onClick={() => finish(undefined)}>{t('newStory.cancel')}</Button>
        <Button disabled={prompt.loading || Boolean(prompt.error) || Boolean(prompt.busyId)} onClick={() => {
          const macroSelections: MacroSelectionMap = {}
          for (const macro of prompt.cardMacros) {
            if (macro.selectedOptionId) {
              macroSelections[macro.name] = { sourceId: `card:${prompt.cardId}`, optionId: macro.selectedOptionId }
            }
          }
          finish({
            extensionAdoptions: prompt.candidates.filter(item => item.selected && !item.issue).map(({ packageId, target }) => ({ packageId, target })),
            playerProfile: prompt.playerProfile,
            ...(Object.keys(macroSelections).length > 0 ? { macroSelections } : {}),
          })
        }}>{t('newStory.start')}</Button>
      </>}>
      {prompt.loading ? <p role="status">{t('newStory.loading')}</p> : prompt.error ? <p role="alert" className={styles.error}>{prompt.error}</p> : <div className={styles.content}>
        <section className={styles.section} aria-labelledby={profileId}>
          <h3 id={profileId}>{t('newStory.playerProfile')}</h3>
          <label className={styles.field}>
            <span>{t('newStory.template')}</span>
            <select autoFocus value={prompt.profileId} aria-describedby={profileHintId} onChange={event => {
              const selectedId = event.currentTarget.value
              setPrompt(current => current ? { ...current, profileId: selectedId,
                playerProfile: copyProfile(current.profiles.find(profile => profile.id === selectedId)) } : current)
            }}>
              <option value="">{t('newStory.blankProfile')}</option>
              {prompt.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name.trim() || 'User'}</option>)}
            </select>
          </label>
          <p id={profileHintId} className={styles.hint}>{t('newStory.profileHint')}</p>
          <div className={styles.field}>
            <label htmlFor={nameId}>{t('newStory.name')}</label>
            <TextInput id={nameId} value={prompt.playerProfile.name} placeholder="User" onChange={event => {
              const name = event.currentTarget.value
              setPrompt(current => current ? { ...current, playerProfile: { ...current.playerProfile, name } } : current)
            }} />
          </div>
          <div className={styles.field}>
            <label htmlFor={descriptionId}>{t('newStory.description')}</label>
            <Textarea id={descriptionId} rows={5} value={prompt.playerProfile.description} placeholder={t('newStory.descriptionPlaceholder')} onChange={event => {
              const description = event.currentTarget.value
              setPrompt(current => current ? { ...current, playerProfile: { ...current.playerProfile, description } } : current)
            }} />
          </div>
        </section>
        {prompt.cardMacros.length > 0 ? (
          <section className={styles.section} aria-label={t('rail.macro')}>
            <h3>{t('rail.macro')}</h3>
            {prompt.cardMacros.map(macro => (
              <label key={macro.name} className={styles.field}>
                <span>{macro.name}</span>
                <select
                  value={macro.selectedOptionId}
                  onChange={event => {
                    const optionId = event.currentTarget.value
                    setPrompt(current => current ? {
                      ...current,
                      cardMacros: current.cardMacros.map(item => item.name === macro.name ? { ...item, selectedOptionId: optionId } : item),
                    } : current)
                  }}
                >
                  {macro.hasDefault ? (
                    <option value="">{macro.defaultLabel ? `${macro.defaultLabel}（默认）` : '默认'}</option>
                  ) : null}
                  {macro.options.map(option => (
                    <option key={option.id} value={option.id}>{option.label || option.id}</option>
                  ))}
                </select>
              </label>
            ))}
          </section>
        ) : null}
        <section className={styles.section} aria-label={t('newStory.extensions')}>
          <h3>{t('newStory.extensions')}</h3>
          <p className={styles.hint}>{t('newStory.extensionsHint')}</p>
          {prompt.actionError ? <p role="alert" className={styles.error}>{prompt.actionError}</p> : null}
          {prompt.candidates.length ? <ul className={styles.list}>{prompt.candidates.map(item => <li key={item.id} className={styles.choiceRow}>
            <div className={styles.choiceRowInner}>
              <Checkbox checked={item.selected} disabled={Boolean(item.issue) || Boolean(prompt.busyId)} label={<span className={styles.identity}>
                <strong>{item.name}</strong><small>{item.issue ?? t(item.target === 'card' ? 'newStory.cardExtension' : 'newStory.globalExtension')}</small>
              </span>} onChange={event => {
                const selected = event.currentTarget.checked
                setPrompt(current => current ? { ...current, candidates: current.candidates.map(candidate => candidate.id === item.id ? { ...candidate, selected } : candidate) } : current)
              }} />
              {item.actionKind === 'install' ? (
                <button
                  type="button"
                  className={styles.inlineActionBtn}
                  disabled={Boolean(prompt.busyId)}
                  onClick={() => void handleInstallCardExtension(item)}
                >
                  {prompt.busyId === item.id ? '安装中…' : '安装并启用'}
                </button>
              ) : item.actionKind === 'enable' && item.extensionPackage ? (
                <button
                  type="button"
                  className={styles.inlineActionBtn}
                  disabled={Boolean(prompt.busyId)}
                  onClick={() => setPendingEnable(item.extensionPackage!)}
                >
                  {prompt.busyId === item.id ? '启用中…' : '启用'}
                </button>
              ) : null}
            </div>
          </li>)}</ul> : <p className={styles.hint}>{t('newStory.noExtensions')}</p>}
        </section>
        <p className={styles.hint}>{t('newStory.confirmHint')}</p>
      </div>}
    </Dialog>
    {pendingEnable ? (
      <ExtensionEnableDialog
        open
        extensionPackage={pendingEnable}
        t={t}
        busy={Boolean(prompt.busyId)}
        onClose={() => setPendingEnable(null)}
        onConfirm={() => void handleConfirmEnable(pendingEnable)}
      />
    ) : null}
  </> : null
  return { choose, dialog }
}
