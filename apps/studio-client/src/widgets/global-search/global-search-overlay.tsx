import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { GlobalSearchHit } from '@loom-studio/shared'
import type {
  Card,
  ListExtensionInstallationsResult,
  LoreMount,
  LoreMountSource,
  ModelProfile,
  PresetToolMount,
  PromptResource,
  ProviderAccount,
} from '../../entities/index.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { StudioPanelId } from '../../shared/studio-shell/studio-layout-store.js'
import { useExtensionIdentities } from '../../shared/ui/extension-icon/extension-icon.js'
import { notify } from '../../shared/notifications/notification-service.js'
import { GlobalSearchDialog, type QuickSwitchDialogState } from './global-search-dialog.js'
import {
  buildQuickSwitchItems,
  getQuickSwitchFilters,
  type QuickSwitchContext,
  type QuickSwitchFilterId,
} from '../../features/global-search/model/quick-switch-model.js'
import { globalSearchResultsOptions } from '../../features/global-search/model/global-search-queries.js'
import { useResourceFrecencyStore } from '../../features/global-search/model/resource-frecency-store.js'
import { useGlobalSearch, type GlobalSearchInput } from '../../features/global-search/model/use-global-search.js'

function useDebouncedValue(value: string, delay = 150): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/** Candidate input, debounce and query results belong to the search overlay. */
export function GlobalSearchOverlay(props: GlobalSearchInput & {
  recent: GlobalSearchHit[]
  quickSwitch?: QuickSwitchContext
  resources?: PromptResource[]
  loreMounts?: LoreMount[]
  toolMounts?: PresetToolMount[]
  currentCard?: Card
  extensionInstallations?: ListExtensionInstallationsResult['installations']
  defaultModel?: { providerProfileId: string; modelId: string } | null
  modelProfiles?: ModelProfile[]
  providerAccounts?: ProviderAccount[]
  onListModels?(accountId: string): Promise<string[]>
  onCreateModel?(accountId: string, modelId: string): Promise<void>
  onSaveModel?(input: Parameters<StudioApi['agentPresets']['update']>[0]): Promise<PromptResource>
  onReplaceCardResources?(cardId: string, resourceIds: string[], expectedVersion?: number): Promise<void>
  onReplaceLoreMounts?(source: LoreMountSource, loreResourceIds: string[]): Promise<void>
  onClose(): void
  onOpenPanel(panel: StudioPanelId): void
  onOpenResult(hit: GlobalSearchHit, query: string): void
  onSelectQuickResource?(resource: PromptResource): void
  onCreateQuickResource?(kind: QuickSwitchContext['kind']): void
  onConfigureQuickPreset?(resource: PromptResource): void
}) {
  const isQuickMode = Boolean(props.quickSwitch)
  const search = useGlobalSearch({
    ...props,
    open: props.open && !isQuickMode,
  })

  const [quickQuery, setQuickQuery] = useState('')
  const [quickFilter, setQuickFilter] = useState<QuickSwitchFilterId>('all')
  const [loreBindingBusy, setLoreBindingBusy] = useState(false)
  const loreBindingBusyRef = useRef(false)
  const quickKey = props.quickSwitch ? `${props.quickSwitch.kind}:${props.quickSwitch.currentResourceId ?? ''}` : ''

  useEffect(() => {
    if (props.open && props.quickSwitch) {
      setQuickQuery('')
      setQuickFilter('all')
    }
  }, [props.open, quickKey])

  const trimmedQuickQuery = quickQuery.trim()
  const debouncedQuickQuery = useDebouncedValue(trimmedQuickQuery)
  const frecencyMap = useResourceFrecencyStore(store => store.byEndpoint[props.endpoint])

  const quickEntryQuery = useInfiniteQuery({
    ...globalSearchResultsOptions({
      api: props.api,
      endpoint: props.endpoint,
      query: trimmedQuickQuery,
      kind: props.quickSwitch?.kind,
      currentCardId: props.currentCardId,
      currentPresetId: props.currentPresetId,
    }),
    enabled: Boolean(
      props.open
      && props.quickSwitch
      && trimmedQuickQuery.length > 0
      && trimmedQuickQuery === debouncedQuickQuery,
    ),
  })

  const extensionIdentities = useExtensionIdentities()

  const lastQuickViewRef = useRef<QuickSwitchDialogState | undefined>(undefined)
  useEffect(() => {
    if (props.open) return
    const timer = window.setTimeout(() => { lastQuickViewRef.current = undefined }, 400)
    return () => window.clearTimeout(timer)
  }, [props.open])

  const quickSwitchView = useMemo<QuickSwitchDialogState | undefined>(() => {
    if (!props.quickSwitch) {
      lastQuickViewRef.current = undefined
      return undefined
    }
    if (!props.open) return lastQuickViewRef.current
    const resources = props.resources ?? []
    const rootIdsByResource = new Map(resources.map(resource => [resource.id, resource.rootNode.id]))
    const filters = getQuickSwitchFilters(props.quickSwitch.kind, Boolean(props.currentCard))
    const { recent, items, bindableItems } = buildQuickSwitchItems({
      kind: props.quickSwitch.kind,
      currentResourceId: props.quickSwitch.currentResourceId,
      query: quickQuery,
      filter: quickFilter,
      resources,
      loreMounts: props.loreMounts,
      toolMounts: props.toolMounts,
      currentCard: props.currentCard,
      extensionInstallations: props.extensionInstallations,
      extensionIdentities,
      defaultModel: props.defaultModel,
      frecencyMap,
    })

    const rawEntries = trimmedQuickQuery.length > 0
      ? quickEntryQuery.data?.pages.flatMap(page => page.items) ?? []
      : []
    const entryHits = rawEntries.filter(hit => {
      if (hit.target.type !== 'resource') return true
      const rootNodeId = rootIdsByResource.get(hit.target.resourceId)
      if (rootNodeId && hit.target.nodeId === rootNodeId && !hit.snippet) return false
      return true
    })

    const debouncing = trimmedQuickQuery.length > 0 && trimmedQuickQuery !== debouncedQuickQuery
    return {
      kind: props.quickSwitch.kind,
      query: quickQuery,
      filter: quickFilter,
      filters,
      recent,
      items,
      bindableItems,
      entryHits,
      loadingEntries: Boolean(
        trimmedQuickQuery.length > 0 && (debouncing || quickEntryQuery.isPending),
      ),
      loadingMoreEntries: quickEntryQuery.isFetchingNextPage,
      hasMoreEntries: Boolean(trimmedQuickQuery.length > 0 && quickEntryQuery.hasNextPage),
      onQueryChange: setQuickQuery,
      onFilterChange: setQuickFilter,
      onLoadMoreEntries: () => {
        if (quickEntryQuery.hasNextPage && !quickEntryQuery.isFetching && !debouncing) {
          void quickEntryQuery.fetchNextPage()
        }
      },
      onSelectResource: resource => {
        props.onSelectQuickResource?.(resource)
      },
      onCreateResource: props.onCreateQuickResource
        ? () => props.onCreateQuickResource?.(props.quickSwitch!.kind)
        : undefined,
      onConfigurePreset: props.quickSwitch.kind === 'preset' ? props.onConfigureQuickPreset : undefined,
      modelPicker: props.quickSwitch.kind === 'preset'
        && props.modelProfiles
        && props.providerAccounts
        && props.onListModels
        && props.onCreateModel
        && props.onSaveModel
        ? {
            defaultModel: props.defaultModel,
            modelProfiles: props.modelProfiles,
            providerAccounts: props.providerAccounts,
            onListModels: props.onListModels,
            onCreateModel: props.onCreateModel,
            onSaveModel: props.onSaveModel,
          }
        : undefined,
      loreBinding: props.quickSwitch.kind === 'lore' && props.onReplaceLoreMounts
        ? {
            canBindCard: Boolean(props.currentCard && props.onReplaceCardResources),
            busy: loreBindingBusy,
            onToggleCardBind: (resourceId, nextBound) => {
              const card = props.currentCard
              if (!card || !props.onReplaceCardResources || loreBindingBusyRef.current) return
              const currentIds = card.promptResourceIds ?? []
              const nextIds = nextBound
                ? [...new Set([...currentIds, resourceId])]
                : currentIds.filter(id => id !== resourceId)
              loreBindingBusyRef.current = true
              setLoreBindingBusy(true)
              void props.onReplaceCardResources(card.id, nextIds, card.version)
                .catch(error => {
                  notify.failure(nextBound ? '添加到当前角色失败' : '解除当前角色绑定失败', error, { id: 'quick-lore-bind-error' })
                })
                .finally(() => {
                  loreBindingBusyRef.current = false
                  setLoreBindingBusy(false)
                })
            },
            onToggleGlobalBind: (resourceId, nextBound) => {
              if (!props.onReplaceLoreMounts || loreBindingBusyRef.current) return
              const currentGlobalIds = (props.loreMounts ?? [])
                .filter(mount => mount.source.kind === 'manual' && mount.source.id === 'global')
                .map(mount => mount.loreResourceId)
              const nextIds = nextBound
                ? [...new Set([...currentGlobalIds, resourceId])]
                : currentGlobalIds.filter(id => id !== resourceId)
              loreBindingBusyRef.current = true
              setLoreBindingBusy(true)
              void props.onReplaceLoreMounts({ kind: 'manual', id: 'global' }, nextIds)
                .catch(error => {
                  notify.failure(nextBound ? '添加到全局失败' : '解除全局绑定失败', error, { id: 'quick-lore-bind-error' })
                })
                .finally(() => {
                  loreBindingBusyRef.current = false
                  setLoreBindingBusy(false)
                })
            },
          }
        : undefined,
    }
  }, [
    props.open,
    props.quickSwitch,
    props.resources,
    props.currentCard,
    props.loreMounts,
    props.toolMounts,
    props.extensionInstallations,
    extensionIdentities,
    props.defaultModel,
    props.modelProfiles,
    props.providerAccounts,
    props.onListModels,
    props.onCreateModel,
    props.onSaveModel,
    props.onReplaceCardResources,
    props.onReplaceLoreMounts,
    props.onSelectQuickResource,
    props.onCreateQuickResource,
    props.onConfigureQuickPreset,
    quickQuery,
    quickFilter,
    loreBindingBusy,
    frecencyMap,
    trimmedQuickQuery,
    debouncedQuickQuery,
    quickEntryQuery.data,
    quickEntryQuery.isPending,
    quickEntryQuery.isFetchingNextPage,
    quickEntryQuery.hasNextPage,
    quickEntryQuery.isFetching,
    quickEntryQuery.fetchNextPage,
  ])

  if (props.open) {
    lastQuickViewRef.current = quickSwitchView
  }

  return (
    <GlobalSearchDialog
      open={props.open}
      search={search}
      recent={props.recent}
      quickSwitch={quickSwitchView}
      t={props.t}
      onClose={props.onClose}
      onOpenPanel={props.onOpenPanel}
      onOpenResult={hit => props.onOpenResult(hit, props.quickSwitch ? quickQuery : search.query)}
    />
  )
}
