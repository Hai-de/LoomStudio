import { ChevronRight, ChevronsUpDown, type LucideIcon } from 'lucide-react'
import type { PromptResource } from '../../../../entities/index.js'
import type { Translator } from '../../../../shared/i18n/index.js'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@loom-studio/ui'
import styles from './context-asset-header.module.scss'

export type ContextAssetPathSegment = {
  id: string
  label: string
  options?: Array<{ id: string; label: string }>
  onSelect?(id: string): void
}

type ContextAssetHeaderProps = {
  breadcrumbs?: ContextAssetPathSegment[]
  Icon: LucideIcon
  title: string
  resources: PromptResource[]
  selectedResourceId?: string
  t: Translator
  onSelectResource?(resourceId: string): void
  onOpenQuickSwitch?(resourceId?: string): void
}

export function ContextAssetHeader(props: ContextAssetHeaderProps) {
  const Icon = props.Icon
  const selectedResource = props.selectedResourceId
    ? props.resources.find(r => r.id === props.selectedResourceId)
    : undefined

  return (
    <div className={styles.headerWrapper} data-loom-component="context-asset-header">
      <div className={styles.headerIdentity}>
        <div className={styles.headerTitle}>
          <Icon aria-hidden="true" />
          <span>{props.title}</span>
        </div>
      </div>
      <div className={styles.headerPath}>
        {selectedResource ? (
          <>
            <ChevronRight aria-hidden="true" className={styles.pathSeparator} />
            {props.onOpenQuickSwitch ? (
              <button
                aria-label={props.t('promptResource.select')}
                className={styles.pathTrigger}
                type="button"
                onClick={() => props.onOpenQuickSwitch?.(selectedResource.id)}
              >
                <span>{readResourceLabel(selectedResource, props.t)}</span>
                <ChevronsUpDown aria-hidden="true" size={12} className={styles.pathSwitchIcon} />
              </button>
            ) : props.onSelectResource && props.resources.length > 0 ? (
              <HeaderPathMenu
                aria-label={props.t('promptResource.select')}
                label={readResourceLabel(selectedResource, props.t)}
                options={props.resources.map(resource => ({
                  id: resource.id,
                  label: readResourceLabel(resource, props.t),
                }))}
                value={selectedResource.id}
                onSelect={props.onSelectResource}
              />
            ) : (
              <span>{readResourceLabel(selectedResource, props.t)}</span>
            )}
          </>
        ) : null}
        {props.breadcrumbs?.map((segment, index) => (
          <span className={styles.breadcrumb} key={`${index}-${segment.id}`}>
            <ChevronRight aria-hidden="true" className={styles.pathSeparator} />
            {segment.options && segment.options.length > 0 ? (
              <HeaderPathMenu
                aria-label={segment.label}
                label={segment.label}
                options={segment.options}
                value={segment.id}
                onSelect={id => segment.onSelect?.(id)}
              />
            ) : <span>{segment.label}</span>}
          </span>
        ))}
      </div>
    </div>
  )
}

function readResourceLabel(resource: PromptResource | undefined, t: Translator): string {
  if (!resource) return '未命名资源'
  return `${resource.rootNode?.label ?? '未命名资源'}${resource.origin?.kind === 'builtin' ? ` · ${t('promptResource.official')}` : ''}`
}

function HeaderPathMenu(props: {
  'aria-label': string
  label: string
  options: Array<{ id: string; label: string }>
  value: string
  onSelect(value: string): void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label={props['aria-label']} className={styles.pathTrigger} type="button">
          <span>{props.label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={styles.pathMenu} sideOffset={6}>
        {props.options.map(option => {
          const current = option.id === props.value
          return (
            <DropdownMenuItem
              aria-current={current ? 'page' : undefined}
              className={styles.pathMenuItem}
              data-current={current ? '' : undefined}
              key={option.id}
              onSelect={() => props.onSelect(option.id)}
            >
              {option.label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
