import * as React from 'react'

export type TabItem<T extends string = string> = {
  id: T
  label: React.ReactNode
  ariaLabel?: string
  disabled?: boolean
  badge?: React.ReactNode
}

export type TabsProps<T extends string = string> = {
  items: ReadonlyArray<TabItem<T>>
  activeId: T
  onChange: (id: T) => void
  ariaLabel?: string
  className?: string
  size?: 'standard' | 'compact'
  align?: 'start' | 'center'
  /** 横向子页签只使用选中下划线，不加整条底部分割线（包括外层容器）。
   *  bordered 仅供确实需要结构分隔的特殊场景显式启用。 */
  bordered?: boolean
}

export type UnderlineTabsProps<T extends string = string> = TabsProps<T>

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect

type IndicatorSnapshot = {
  activeId: string
  left: number
  width: number
}

// 记住同一组页签（按 ariaLabel）上一次可见实例的指示线位置。
// 这样无论面板是卸载重挂载（如模型面板），还是在 MobileTabPages 中通过
// display: none 切换多个同组实例（如宏、日志、扩展面板），都能平滑滑过和滑回。
const lastIndicatorByLabel = new Map<string, IndicatorSnapshot>()

function isReducedMotion(): boolean {
  if (typeof document === 'undefined') return false
  const mode = document.documentElement.dataset.loomMotion
  if (mode === 'reduce') return true
  if (mode === 'full') return false
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function resolveShellEasing(): string {
  if (typeof document === 'undefined') return 'cubic-bezier(0.2, 0, 0.2, 1)'
  const value = getComputedStyle(document.documentElement).getPropertyValue('--loom-shell-motion-easing').trim()
  return value || 'cubic-bezier(0.2, 0, 0.2, 1)'
}

function readCurrentVisualRect(el: HTMLDivElement, fallback: IndicatorSnapshot | undefined): { left: number; width: number } | undefined {
  if (typeof getComputedStyle === 'undefined') return fallback
  const computed = getComputedStyle(el)
  const width = Number.parseFloat(computed.width)
  let left = fallback?.left ?? 0
  if (computed.transform && computed.transform !== 'none') {
    try {
      left = new DOMMatrixReadOnly(computed.transform).m41
    } catch {
      left = fallback?.left ?? 0
    }
  }
  if (Number.isFinite(width) && width > 0) {
    return { left, width }
  }
  return fallback
}

export function Tabs<T extends string = string>(props: TabsProps<T>) {
  const {
    items,
    activeId,
    onChange,
    ariaLabel,
    className,
    size = 'standard',
    align = 'start',
    bordered = false,
  } = props

  const navRef = React.useRef<HTMLElement | null>(null)
  const indicatorRef = React.useRef<HTMLDivElement | null>(null)
  const buttonRefs = React.useRef<Map<T, HTMLButtonElement>>(new Map())
  const mountedRef = React.useRef(false)
  const wasHiddenRef = React.useRef(false)
  const currentTargetRef = React.useRef<IndicatorSnapshot | undefined>(undefined)
  const animationRef = React.useRef<Animation | undefined>(undefined)

  const syncIndicator = React.useCallback((reason: 'layout' | 'resize') => {
    const nav = navRef.current
    const indicatorEl = indicatorRef.current
    const button = buttonRefs.current.get(activeId)
    if (!nav || !indicatorEl || !button) {
      if (indicatorEl) indicatorEl.style.opacity = '0'
      return
    }

    // 隐藏态（如 MobileTabPages 中 display: none 的非活动页）不读取 0 坐标，
    // 也不覆盖共享位置快照，并标记等待下次可见时参与跨实例滑动。
    const isVisible = nav.getClientRects().length > 0 && button.offsetWidth > 0
    if (!isVisible) {
      wasHiddenRef.current = true
      return
    }

    const left = button.offsetLeft
    const width = button.offsetWidth
    const memoryKey = ariaLabel || undefined
    const previous = memoryKey ? lastIndicatorByLabel.get(memoryKey) : undefined
    const isRevealing = !mountedRef.current || wasHiddenRef.current
    const reduced = isReducedMotion()

    const prevTarget = currentTargetRef.current
    const targetUnchanged =
      prevTarget !== undefined
      && prevTarget.activeId === activeId
      && Math.abs(prevTarget.left - left) <= 0.5
      && Math.abs(prevTarget.width - width) <= 0.5

    // 初次挂载后的 ResizeObserver 回调若目标未变，直接跳过，避免打断刚启动的滑动动画。
    if (reason === 'resize' && !wasHiddenRef.current && targetUnchanged) {
      return
    }

    let from: { left: number; width: number } | undefined
    if (!reduced) {
      if (isRevealing) {
        if (previous && previous.activeId !== activeId) {
          from = { left: previous.left, width: previous.width }
        }
      } else if (reason === 'layout' && prevTarget && prevTarget.activeId !== activeId) {
        from = readCurrentVisualRect(indicatorEl, prevTarget)
      }
    }

    mountedRef.current = true
    wasHiddenRef.current = false
    currentTargetRef.current = { activeId, left, width }
    if (memoryKey) {
      lastIndicatorByLabel.set(memoryKey, { activeId, left, width })
    }

    animationRef.current?.cancel()
    animationRef.current = undefined

    indicatorEl.style.transform = `translateX(${left}px)`
    indicatorEl.style.width = `${width}px`
    indicatorEl.style.opacity = '1'

    if (
      from
      && typeof indicatorEl.animate === 'function'
      && (Math.abs(from.left - left) > 0.5 || Math.abs(from.width - width) > 0.5)
    ) {
      const animation = indicatorEl.animate(
        [
          { transform: `translateX(${from.left}px)`, width: `${from.width}px` },
          { transform: `translateX(${left}px)`, width: `${width}px` },
        ],
        {
          duration: 240,
          easing: resolveShellEasing(),
        },
      )
      animationRef.current = animation
      animation.onfinish = () => {
        if (animationRef.current === animation) {
          animationRef.current = undefined
        }
      }
      animation.oncancel = () => {
        if (animationRef.current === animation) {
          animationRef.current = undefined
        }
      }
    }
  }, [activeId, ariaLabel])

  const syncIndicatorRef = React.useRef(syncIndicator)
  syncIndicatorRef.current = syncIndicator

  useIsomorphicLayoutEffect(() => {
    syncIndicator('layout')
  }, [syncIndicator, items.length])

  React.useEffect(() => {
    const nav = navRef.current
    if (!nav || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      syncIndicatorRef.current('resize')
    })

    observer.observe(nav)
    return () => {
      observer.disconnect()
    }
  }, [])

  React.useEffect(() => {
    return () => {
      animationRef.current?.cancel()
      animationRef.current = undefined
    }
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()

    const enabledIndices = items
      .map((item, index) => (!item.disabled ? index : -1))
      .filter(index => index !== -1)
    if (enabledIndices.length === 0) return

    let targetIndex = currentIndex
    if (event.key === 'Home') {
      targetIndex = enabledIndices[0]
    } else if (event.key === 'End') {
      targetIndex = enabledIndices[enabledIndices.length - 1]
    } else if (event.key === 'ArrowRight') {
      const currentPos = enabledIndices.indexOf(currentIndex)
      targetIndex = enabledIndices[(currentPos + 1) % enabledIndices.length]
    } else if (event.key === 'ArrowLeft') {
      const currentPos = enabledIndices.indexOf(currentIndex)
      targetIndex = enabledIndices[(currentPos - 1 + enabledIndices.length) % enabledIndices.length]
    }

    const targetItem = items[targetIndex]
    if (targetItem && targetItem.id !== activeId) {
      onChange(targetItem.id)
    }
    const targetButton = buttonRefs.current.get(targetItem.id)
    targetButton?.focus()
    targetButton?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }

  const containerClasses = [
    size === 'compact' ? 'compact' : undefined,
    align === 'center' ? 'alignCenter' : undefined,
    className,
  ].filter(Boolean).join(' ') || undefined

  return (
    <nav
      ref={navRef}
      aria-label={ariaLabel}
      className={containerClasses}
      data-align={align}
      data-bordered={bordered ? 'true' : undefined}
      data-loom-ui-tabs=""
      data-size={size}
      role="tablist"
    >
      {items.map((item, index) => {
        const isActive = item.id === activeId

        return (
          <button
            key={item.id}
            ref={element => {
              if (element) {
                buttonRefs.current.set(item.id, element)
              } else {
                buttonRefs.current.delete(item.id)
              }
            }}
            aria-label={item.ariaLabel}
            aria-selected={isActive}
            data-active={isActive ? 'true' : undefined}
            data-loom-ui-tabs-button=""
            disabled={item.disabled}
            role="tab"
            tabIndex={isActive ? 0 : -1}
            type="button"
            onClick={() => {
              if (!item.disabled && item.id !== activeId) {
                onChange(item.id)
              }
            }}
            onKeyDown={event => handleKeyDown(event, index)}
          >
            <span>{item.label}</span>
            {item.badge ? <span data-loom-ui-tabs-badge="">{item.badge}</span> : null}
          </button>
        )
      })}
      <div
        ref={indicatorRef}
        aria-hidden="true"
        data-loom-ui-tabs-indicator=""
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
      />
    </nav>
  )
}

export const UnderlineTabs = Tabs
